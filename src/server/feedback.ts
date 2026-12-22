// Feedback from testers: checked, stored, and forwarded to a chat webhook (Discord) if one is configured.
// Where it ends up: the server log always, a file if FEEDBACK_FILE is set, and the webhook if FEEDBACK_WEBHOOK is set.
// The free Render plan forgets files on every restart, so the webhook is the place that keeps the messages.

import { appendFile } from 'node:fs/promises';

export const KINDS = ['bug', 'idea', 'other'] as const;
export type FeedbackKind = (typeof KINDS)[number];

export interface Feedback {
  kind: FeedbackKind;
  message: string;
  contact: string;
  context: string;
}

export const MAX_MESSAGE = 1000;
export const MAX_BODY = 6000;

const clean = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : '';

/** Returns the cleaned feedback, or a short reason it was refused. */
export function parseFeedback(raw: unknown): Feedback | string {
  if (typeof raw !== 'object' || raw === null) return 'Send a JSON object.';
  const o = raw as Record<string, unknown>;
  const message = clean(o.message, MAX_MESSAGE);
  if (message.length < 3) return 'Write a few words so we know what you mean.';
  const kind = KINDS.includes(o.kind as FeedbackKind) ? (o.kind as FeedbackKind) : 'other';
  return { kind, message, contact: clean(o.contact, 80), context: clean(o.context, 300) };
}

export function formatFeedback(f: Feedback, at = new Date()): string {
  const icon = f.kind === 'bug' ? 'Bug' : f.kind === 'idea' ? 'Idea' : 'Feedback';
  const lines = [`**${icon}** (${at.toISOString().slice(0, 16).replace('T', ' ')} UTC)`, f.message];
  if (f.contact) lines.push(`From: ${f.contact}`);
  if (f.context) lines.push(`_${f.context}_`);
  return lines.join('\n').slice(0, 1900);
}

/** At most `max` per `windowMs` for each sender. */
export class RateLimit {
  private hits = new Map<string, number[]>();
  constructor(
    private max = 5,
    private windowMs = 10 * 60_000,
  ) {}
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 2000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    return true;
  }
}

export interface FeedbackSinks {
  webhook?: string;
  /** ntfy.sh topic name (or a full URL): pushes each message to the phone app, no account needed. */
  ntfy?: string;
  file?: string;
  log?: (line: string) => void;
}

/** Store it everywhere that is configured. A failing sink never makes the sender's request fail. */
export async function storeFeedback(f: Feedback, sinks: FeedbackSinks, at = new Date()): Promise<void> {
  const text = formatFeedback(f, at);
  (sinks.log ?? console.log)(`[feedback] ${JSON.stringify({ at: at.toISOString(), ...f })}`);
  const jobs: Promise<unknown>[] = [];
  if (sinks.file) jobs.push(appendFile(sinks.file, JSON.stringify({ at: at.toISOString(), ...f }) + '\n').catch((e) => console.error('[feedback] file failed:', e?.message)));
  if (sinks.webhook) {
    // `content` is Discord's field, `text` is Slack's. Mentions are switched off so nobody can ping a whole server.
    jobs.push(sendWebhook(sinks.webhook, JSON.stringify({ content: text, text, allowed_mentions: { parse: [] } })));
  }
  if (sinks.ntfy) jobs.push(sendNtfy(sinks.ntfy, f, text));
  await Promise.all(jobs);
}

async function sendNtfy(target: string, f: Feedback, text: string): Promise<void> {
  const url = /^https?:\/\//.test(target) ? target : `https://ntfy.sh/${encodeURIComponent(target)}`;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Title: `Pablo feedback (${f.kind})`, Tags: f.kind === 'bug' ? 'bug' : f.kind === 'idea' ? 'bulb' : 'speech_balloon' },
      body: text,
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error('[feedback] ntfy answered', r.status);
  } catch (e: any) {
    console.error('[feedback] ntfy failed:', e?.message);
  }
}

/** Posts to the webhook. Discord sometimes answers 429 ("slow down", often because a shared host IP is busy), so wait the time it asks for and try again, at most 3 attempts. */
async function sendWebhook(url: string, body: string): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(8000) });
      if (r.ok) return;
      const detail = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      console.error(`[feedback] webhook answered ${r.status} (attempt ${attempt}) retry-after=${r.headers.get('retry-after')} ${detail}`);
      if (r.status !== 429 && r.status < 500) return;
      const wait = Number(r.headers.get('retry-after')) || 1;
      if (wait > 10) return; // a long block (shared host IP): retrying now only wastes time
      await new Promise((res) => setTimeout(res, wait * 1000));
    } catch (e: any) {
      console.error(`[feedback] webhook failed (attempt ${attempt}):`, e?.message);
    }
  }
}
