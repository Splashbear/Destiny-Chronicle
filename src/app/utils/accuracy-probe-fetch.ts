/** Readable description of an error, including Angular HttpErrorResponse (not an Error subclass). */
export function describeAccuracyProbeError(err: unknown): string {
  if (err instanceof Error) {
    const e = err as Error & { status?: number };
    if (typeof e.status === 'number') return describeHttp(err as unknown as Record<string, unknown>);
    return err.message;
  }
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e['status'] === 'number') return describeHttp(e);
    if (typeof e['message'] === 'string' && e['message']) return e['message'];
    try {
      return JSON.stringify(err) || String(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

function describeHttp(e: Record<string, unknown>): string {
  const status = Number(e['status']);
  const body = e['error'];
  let detail = '';
  if (typeof body === 'string') detail = body.slice(0, 200);
  else if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    detail = String(b['error'] || b['message'] || b['ErrorStatus'] || '').slice(0, 200);
  }
  const statusText = typeof e['statusText'] === 'string' ? e['statusText'] : '';
  const label = status === 0
    ? 'network error or connection reset (HTTP 0)'
    : `HTTP ${status}${statusText ? ` ${statusText}` : ''}`;
  return detail ? `${label}: ${detail}` : label;
}

function transient(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: unknown; name?: unknown };
  if (e.name === 'TimeoutError') return true;
  if (typeof e.status !== 'number') return false;
  return e.status === 0 || e.status === 408 || e.status === 429 || (e.status >= 500 && e.status <= 599);
}

/**
 * Fetch a post-cutoff PGCR for the accuracy probe. Retries transient HTTP and network failures;
 * a missing report (null) still fails, so the probe never silently changes the counted partners.
 */
export async function fetchAccuracyCutoffPgcr(
  fetchPgcr: (instanceId: string, game: 'D1' | 'D2') => Promise<unknown>,
  instanceId: string,
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<unknown> {
  const attempts = opts.attempts ?? 4;
  const delay = opts.delayMs ?? 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchPgcr(instanceId, 'D2');
    } catch (err) {
      if (attempt >= attempts || !transient(err)) {
        throw new Error(
          `[accuracy] Played With cutoff PGCR ${instanceId} failed after ${attempt} attempt(s): ${describeAccuracyProbeError(err)}`
        );
      }
      await sleep(delay * 2 ** (attempt - 1));
    }
  }
}
