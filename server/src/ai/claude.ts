import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';

let client: Anthropic | null = null;

export function claude(): Anthropic {
  if (!config.anthropic.enabled) {
    throw new NotConfiguredError('AI generation', 'set ANTHROPIC_API_KEY on the server (see .env.example)');
  }
  client ??= new Anthropic();
  return client;
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

interface BaseOpts {
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  signal?: AbortSignal;
  maxTokens?: number;
  effort?: Effort;
}

function baseParams(o: BaseOpts) {
  return {
    model: config.anthropic.model,
    max_tokens: o.maxTokens ?? 64000,
    system: o.system,
    messages: o.messages,
    // Server-side refusal fallback: if the primary model declines, the API re-routes the request.
    betas: [FALLBACK_BETA],
    fallbacks: 'default' as const,
  };
}

/** Maps provider errors to user-facing HTTP errors (aborts and our own errors pass through). */
export function translateError(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof Anthropic.APIUserAbortError) throw err;
  if (err instanceof Anthropic.AuthenticationError) {
    throw new HttpError(502, 'AI_AUTH', 'The AI provider rejected the server API key. Check ANTHROPIC_API_KEY.');
  }
  if (err instanceof Anthropic.RateLimitError) {
    throw new HttpError(503, 'AI_RATE_LIMIT', 'The AI provider is rate limiting requests. Please retry shortly.');
  }
  if (err instanceof Anthropic.BadRequestError) {
    throw new HttpError(400, 'AI_BAD_REQUEST', `AI request rejected: ${err.message}`);
  }
  if (err instanceof Anthropic.APIError) {
    throw new HttpError(502, 'AI_ERROR', `AI provider error (${err.status ?? 'network'}): ${err.message}`);
  }
  throw err;
}

function checkStop(msg: Anthropic.Beta.BetaMessage) {
  if (msg.stop_reason === 'refusal') {
    throw new HttpError(422, 'AI_REFUSED', 'The AI declined this request. Please rephrase it.');
  }
  if (msg.stop_reason === 'max_tokens') {
    throw new HttpError(422, 'AI_TRUNCATED', 'The result was too long. Try a smaller request or split it into parts.');
  }
}

function textOf(msg: Anthropic.Beta.BetaMessage) {
  return msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/** Full text generation (streamed internally to avoid HTTP timeouts on long outputs). */
export async function generateText(o: BaseOpts): Promise<string> {
  try {
    const stream = claude().beta.messages.stream(
      { ...baseParams(o), output_config: { effort: o.effort ?? 'medium' } },
      { signal: o.signal },
    );
    const msg = await stream.finalMessage();
    checkStop(msg);
    return textOf(msg);
  } catch (err) {
    translateError(err);
  }
}

/** Structured JSON generation constrained by a JSON schema (structured outputs). */
export async function generateJSON<T>(o: BaseOpts & { schema: Record<string, unknown> }): Promise<T> {
  try {
    const stream = claude().beta.messages.stream(
      {
        ...baseParams(o),
        output_config: { effort: o.effort ?? 'medium', format: { type: 'json_schema', schema: o.schema } },
      },
      { signal: o.signal },
    );
    const msg = await stream.finalMessage();
    checkStop(msg);
    const text = textOf(msg);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new HttpError(502, 'AI_BAD_JSON', 'The AI returned an invalid result. Please try again.');
    }
  } catch (err) {
    translateError(err);
  }
}

/** Streams text deltas to a callback; resolves with the full text. */
export async function streamText(o: BaseOpts & { onDelta: (t: string) => void }): Promise<string> {
  try {
    const stream = claude().beta.messages.stream(
      { ...baseParams(o), output_config: { effort: o.effort ?? 'low' } },
      { signal: o.signal },
    );
    stream.on('text', (t) => o.onDelta(t));
    const msg = await stream.finalMessage();
    checkStop(msg);
    return textOf(msg);
  } catch (err) {
    translateError(err);
  }
}

export const langInstruction = (lang: string | undefined) =>
  lang === 'en'
    ? 'Write all user-facing text in English.'
    : 'Write all user-facing text in Modern Standard Arabic unless the user explicitly asks for another language. Arabic layouts must use dir="rtl".';

/** Helpers to build strict JSON schemas (structured outputs require additionalProperties:false + all required). */
export const S = {
  str: (description?: string) => ({ type: 'string', ...(description ? { description } : {}) }),
  num: () => ({ type: 'number' }),
  bool: () => ({ type: 'boolean' }),
  arr: (items: Record<string, unknown>) => ({ type: 'array', items }),
  enm: (values: string[]) => ({ type: 'string', enum: values }),
  obj: (props: Record<string, Record<string, unknown>>) => ({
    type: 'object',
    properties: props,
    required: Object.keys(props),
    additionalProperties: false,
  }),
};
