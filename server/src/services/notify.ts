import nodemailer from 'nodemailer';
import { db, now } from '../db.js';
import { config } from '../config.js';

const transport = config.smtp.url ? nodemailer.createTransport(config.smtp.url) : null;

/** Stores an in-app notification and, when SMTP is configured, sends an email copy. */
export async function notify(userId: string, type: string, title: string, body: string) {
  db.prepare('INSERT INTO notifications (user_id, type, title, body, created_at) VALUES (?,?,?,?,?)').run(
    userId,
    type,
    title,
    body,
    now(),
  );
  if (!transport) return;
  const u = db.prepare('SELECT email FROM users WHERE id = ?').get(userId) as { email: string } | undefined;
  if (!u) return;
  try {
    await transport.sendMail({ from: config.smtp.from, to: u.email, subject: `IDEA AI — ${title}`, text: body });
  } catch (e) {
    console.error('[mail] failed to send', (e as Error).message);
  }
}
