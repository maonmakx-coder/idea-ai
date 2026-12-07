import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { isPremium } from './subscription.js';

export type ToolName = 'website' | 'design' | 'video' | 'office' | 'windows' | 'code' | 'chat' | 'image' | 'logo' | 'video-ai' | 'writer' | 'pdf' | 'dev';

export const QUOTA_EXCEEDED_MESSAGE =
  'You have used all 5 free AI operations. Your free access will be restored in 12 hours. Subscribe to IDEA AI for premium access.';

interface QuotaRow {
  user_id: string;
  window_start: number | null;
  used: number;
}

function loadQuota(userId: string, t: number): QuotaRow {
  db.prepare('INSERT OR IGNORE INTO usage_quota (user_id, window_start, used) VALUES (?, NULL, 0)').run(userId);
  const row = db.prepare('SELECT * FROM usage_quota WHERE user_id = ?').get(userId) as QuotaRow;
  // Window elapsed -> restore the full allowance (server time only).
  if (row.window_start !== null && t >= row.window_start + config.quota.windowMs) {
    db.prepare('UPDATE usage_quota SET window_start = NULL, used = 0 WHERE user_id = ?').run(userId);
    return { ...row, window_start: null, used: 0 };
  }
  return row;
}

function expireStaleReservations(userId: string, t: number) {
  db.prepare(
    `UPDATE ai_operations SET status = 'expired', idempotency_key = NULL, finished_at = ?
     WHERE user_id = ? AND status = 'pending' AND COALESCE(heartbeat_at, created_at) < ?`,
  ).run(t, userId, t - config.quota.reservationTtlMs);
}

function pendingCount(userId: string): number {
  return (
    db.prepare(`SELECT COUNT(*) AS n FROM ai_operations WHERE user_id = ? AND status = 'pending'`).get(userId) as {
      n: number;
    }
  ).n;
}

export function getUsage(userId: string) {
  const t = now();
  const premium = isPremium(userId);
  const limit = premium ? config.quota.premiumOps : config.quota.freeOps;
  const q = db.transaction(() => {
    expireStaleReservations(userId, t);
    return { row: loadQuota(userId, t), pending: pendingCount(userId) };
  }).immediate();
  const used = Math.min(q.row.used, limit);
  return {
    plan: premium ? ('premium' as const) : ('free' as const),
    limit,
    used,
    remaining: Math.max(0, limit - q.row.used),
    pending: q.pending,
    windowStart: q.row.window_start,
    resetAt: q.row.window_start !== null ? q.row.window_start + config.quota.windowMs : null,
    windowHours: config.quota.windowMs / 3600_000,
    serverTime: t,
  };
}

/**
 * Atomically reserves one operation slot. Pending reservations count against the
 * allowance so concurrent requests from several tabs/devices cannot exceed the limit.
 */
export function reserveOperation(userId: string, tool: ToolName, action: string, idempotencyKey?: string) {
  const t = now();
  const premium = isPremium(userId);
  const limit = premium ? config.quota.premiumOps : config.quota.freeOps;
  const key = idempotencyKey?.slice(0, 100) || null;

  return db.transaction(() => {
    expireStaleReservations(userId, t);
    if (key) {
      const dup = db
        .prepare('SELECT status FROM ai_operations WHERE user_id = ? AND idempotency_key = ?')
        .get(userId, key) as { status: string } | undefined;
      if (dup) {
        throw new HttpError(
          409,
          'DUPLICATE_REQUEST',
          dup.status === 'pending' ? 'This request is already being processed' : 'This request was already completed',
        );
      }
    }
    const q = loadQuota(userId, t);
    const pending = pendingCount(userId);
    if (q.used + pending >= limit) {
      const resetAt = q.window_start !== null ? q.window_start + config.quota.windowMs : null;
      if (!premium && q.used >= limit) {
        throw new HttpError(429, 'QUOTA_EXCEEDED', QUOTA_EXCEEDED_MESSAGE, { resetAt, limit, plan: 'free' });
      }
      if (q.used >= limit) {
        throw new HttpError(429, 'QUOTA_EXCEEDED', 'You have reached the premium usage limit for this window.', {
          resetAt,
          limit,
          plan: 'premium',
        });
      }
      throw new HttpError(429, 'TOO_MANY_PENDING', 'Please wait for your running AI operations to finish.', {
        resetAt,
        limit,
      });
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO ai_operations (id, user_id, tool, action, status, idempotency_key, plan, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ).run(id, userId, tool, action.slice(0, 60), key, premium ? 'premium' : 'free', t);
    return id;
  }).immediate();
}

/** Marks a reservation as successfully completed and charges it to the current window. */
export function completeOperation(opId: string) {
  const t = now();
  db.transaction(() => {
    const op = db.prepare('SELECT user_id, status FROM ai_operations WHERE id = ?').get(opId) as
      | { user_id: string; status: string }
      | undefined;
    if (!op || (op.status !== 'pending' && op.status !== 'expired')) return;
    const q = loadQuota(op.user_id, t);
    db.prepare(`UPDATE ai_operations SET status = 'completed', finished_at = ? WHERE id = ?`).run(t, opId);
    db.prepare('UPDATE usage_quota SET used = used + 1, window_start = ? WHERE user_id = ?').run(
      q.window_start ?? t,
      op.user_id,
    );
  }).immediate();
}

/** Keeps a long-running reservation (e.g. a video render) from expiring while its job is still working. */
export function touchOperation(opId: string) {
  db.prepare(`UPDATE ai_operations SET heartbeat_at = ? WHERE id = ? AND status = 'pending'`).run(now(), opId);
}

/** Releases a reservation without charging it (failed or cancelled request). */
export function releaseOperation(opId: string, status: 'failed' | 'cancelled', error?: string) {
  db.prepare(
    `UPDATE ai_operations SET status = ?, error = ?, idempotency_key = NULL, finished_at = ?
     WHERE id = ? AND status = 'pending'`,
  ).run(status, error?.slice(0, 500) ?? null, now(), opId);
}

export class OperationCancelled extends Error {
  constructor() {
    super('Operation cancelled by client');
  }
}

/**
 * Wraps an AI call with the quota lifecycle: reserve -> run -> complete (counted) or
 * release (not counted) on failure / client disconnect.
 */
export async function runAiOperation<T>(
  req: Request,
  res: Response,
  meta: { tool: ToolName; action: string },
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return runMeteredOperation(req, res, meta, async (signal) => ({ value: await fn(signal), charge: true }));
}

/**
 * Like runAiOperation, but the finished callback decides whether the operation is charged:
 * a chat turn whose every tool call failed is released instead of counted.
 */
export interface MeteredContext {
  opId: string;
  /**
   * Hands the reservation over to a background job (e.g. a video render started from the chat):
   * the job then completes or releases it, and this request no longer does.
   */
  transfer: () => string;
}

export async function runMeteredOperation<T>(
  req: Request,
  res: Response,
  meta: { tool: ToolName; action: string },
  fn: (signal: AbortSignal, ctx: MeteredContext) => Promise<{ value: T; charge: boolean; note?: string }>,
): Promise<T> {
  const user = req.user!;
  const opId = reserveOperation(user.id, meta.tool, meta.action, req.get('idempotency-key') ?? undefined);
  const controller = new AbortController();
  let transferred = false;
  const ctx: MeteredContext = {
    opId,
    transfer: () => {
      transferred = true;
      return opId;
    },
  };
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.on('close', onClose);
  try {
    const out = await fn(controller.signal, ctx);
    if (transferred) return out.value;
    if (controller.signal.aborted) throw new OperationCancelled();
    if (out.charge) completeOperation(opId);
    else releaseOperation(opId, 'failed', out.note ?? 'No result was produced');
    return out.value;
  } catch (err) {
    if (!transferred) {
      releaseOperation(
        opId,
        controller.signal.aborted ? 'cancelled' : 'failed',
        err instanceof Error ? err.message : String(err),
      );
    }
    throw err;
  } finally {
    res.off('close', onClose);
  }
}
