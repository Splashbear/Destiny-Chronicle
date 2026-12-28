export class TransientHttpError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'TransientHttpError';
  }
}

export function isTransientStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

export function isTransientError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof TransientHttpError) return isTransientStatus(error.status);
  const e = error as { status?: number; statusCode?: number; code?: string; name?: string; message?: string; cause?: unknown };
  const status = Number(e.status ?? e.statusCode);
  if (Number.isFinite(status) && status > 0) return isTransientStatus(status);
  const text = `${e.code || ''} ${e.name || ''} ${e.message || ''}`;
  if (/ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|UND_ERR|fetch failed|network|socket hang up|AbortError|TimeoutError|HTTP (429|5\d\d)/i.test(text)) {
    return true;
  }
  return e.cause ? isTransientError(e.cause) : false;
}

export function retryAfterMs(headers: unknown, now = Date.now()): number | undefined {
  if (!headers) return undefined;
  let value: string | null | undefined;
  const h = headers as { get?: (name: string) => string | null; [key: string]: unknown };
  if (typeof h.get === 'function') value = h.get('retry-after');
  else value = (h['retry-after'] ?? h['Retry-After']) as string | undefined;
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  signal?: { aborted: boolean };
}

/** Retry transient Bungie / network failures with exponential backoff. */
export async function withTransientRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, opts.attempts ?? 4);
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 30_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= attempts || opts.signal?.aborted || !isTransientError(error)) throw error;
      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const requested = error instanceof TransientHttpError ? error.retryAfterMs : undefined;
      // Do not retry earlier than Bungie asked; if it asks for a very long wait, give up for now.
      if (requested !== undefined && requested > max) throw error;
      const delay = Math.max(backoff, requested ?? 0);
      opts.onRetry?.(error, attempt, delay);
      await sleep(delay);
      if (opts.signal?.aborted) throw error;
    }
  }
}
