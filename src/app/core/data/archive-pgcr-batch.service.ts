import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { pgcrLiteToBungieShape } from '../../utils/pgcr-lite-to-bungie-shape';

export type PgcrGame = 'D1' | 'D2';

export interface ArchiveOnlyBatchOutcome {
  /** False when the archive API does not offer archive-only batches (older release). */
  supported: boolean;
  /** True when the lookup changed while this ran; results must not be used. */
  cancelled: boolean;
  /** Bungie-shaped PGCRs keyed by instance id. */
  found: Map<string, Record<string, unknown>>;
  /** Ids the archive proved absent, or that stayed unresolved; caller uses its Bungie fallback. */
  toBungie: string[];
}

export type ArchiveBatchShare =
  | { state: 'found'; body: Record<string, unknown> }
  | { state: 'absent' }
  | { state: 'released' };

interface BatchSlot {
  promise: Promise<ArchiveBatchShare>;
  resolve: (v: ArchiveBatchShare) => void;
}

interface ArchiveOnlyBatchBody {
  game?: string;
  archiveOnly?: boolean;
  found?: Record<string, unknown>;
  missing?: unknown[];
  timedOut?: unknown[];
}

const DEFAULT_MAX_BATCH = 50;
const MAX_THROTTLE_RETRIES = 4;
const MAX_CONCURRENT_BATCHES = 4;
const MAX_THROTTLE_WAIT_MS = 60_000;

/**
 * Bulk archive PGCR reads for Firsts scans, using the archive-only batch endpoint.
 *
 * One batch request replaces up to 50 single archive lookups, so scans stay well
 * under the archive rate limit. The mode is feature-detected once per session;
 * against an older API the caller keeps today's per-id behaviour.
 */
@Injectable({ providedIn: 'root' })
export class ArchivePgcrBatchService {
  private supportProbe: Promise<{ supported: boolean; maxBatch: number }> | null = null;
  private lookupKey: string | null = null;
  private generation = 0;
  /** At most this many archive-only batch requests in flight from this tab, matching the API batch pool. */
  private batchSlotsInUse = 0;
  private batchSlotWaiters: Array<() => void> = [];

  private async acquireBatchSlot(): Promise<void> {
    if (this.batchSlotsInUse < MAX_CONCURRENT_BATCHES) {
      this.batchSlotsInUse++;
      return;
    }
    await new Promise<void>(resolve => this.batchSlotWaiters.push(resolve));
  }

  private releaseBatchSlot(): void {
    const next = this.batchSlotWaiters.shift();
    if (next) {
      next();
      return;
    }
    this.batchSlotsInUse = Math.max(0, this.batchSlotsInUse - 1);
  }
  /** game|instanceId -> slot for ids queued or in flight in an archive-only batch. */
  private batchSlots = new Map<string, BatchSlot>();
  private incompleteFirsts = false;

  /** A Firsts PGCR lookup could not be finished (archive timed out and Bungie fallback failed). */
  markFirstsIncomplete(): void {
    this.incompleteFirsts = true;
  }

  firstsIncomplete(): boolean {
    return this.incompleteFirsts;
  }

  private slotKey(game: PgcrGame, id: string): string {
    return game + '|' + String(id);
  }

  private claimSlots(game: PgcrGame, ids: string[]): void {
    for (const id of ids) {
      const key = this.slotKey(game, id);
      if (this.batchSlots.has(key)) continue;
      let resolve!: (v: ArchiveBatchShare) => void;
      const promise = new Promise<ArchiveBatchShare>(r => (resolve = r));
      this.batchSlots.set(key, { promise, resolve });
    }
  }

  private settleSlot(game: PgcrGame, id: string, value: ArchiveBatchShare): void {
    const key = this.slotKey(game, id);
    const slot = this.batchSlots.get(key);
    if (!slot) return;
    this.batchSlots.delete(key);
    slot.resolve(value);
  }

  private releaseSlots(game: PgcrGame, ids: Iterable<string>, value: ArchiveBatchShare): void {
    for (const id of ids) this.settleSlot(game, id, value);
  }

  /**
   * Single archive lookups call this first. If the id is queued or in flight in an
   * archive-only batch, wait for the batch instead of sending a second archive request.
   * Returns null when no batch holds the id.
   */
  waitIfBatched(game: PgcrGame, id: string): Promise<ArchiveBatchShare> | null {
    const slot = this.batchSlots.get(this.slotKey(game, id));
    return slot ? slot.promise : null;
  }

  constructor(private http: HttpClient) {}

  /** Called when the loaded accounts change; in-flight bulk reads for the old lookup stop. */
  noteLookup(players: Array<{ game?: string; membershipType?: number | string; membershipId?: string }>): void {
    const key = (players || [])
      .map(p => `${p.game || ''}|${p.membershipType ?? ''}|${p.membershipId || ''}`)
      .sort()
      .join(',');
    if (this.lookupKey === null) {
      this.lookupKey = key;
      return;
    }
    if (key !== this.lookupKey) {
      this.lookupKey = key;
      this.generation++;
      this.incompleteFirsts = false;
    }
  }

  currentGeneration(): number {
    return this.generation;
  }

  private get enabled(): boolean {
    return environment.useExternalPgcr && !!environment.pgcrApiRoot?.trim();
  }

  private url(path: string): string {
    const root = environment.pgcrApiRoot.replace(/\/+$/, '');
    return `${root}${path}`;
  }

  private headers(): HttpHeaders {
    const h: Record<string, string> = { 'Content-Type': 'application/json', 'X-DC-Client': 'web' };
    const key = environment.pgcrApiKey?.trim();
    if (key) {
      h['X-API-Key'] = key;
    }
    return new HttpHeaders(h);
  }

  /** Feature detection: new APIs answer { archiveOnlyBatch: true }; older ones answer 400. */
  probeSupport(): Promise<{ supported: boolean; maxBatch: number }> {
    if (!this.enabled) {
      return Promise.resolve({ supported: false, maxBatch: DEFAULT_MAX_BATCH });
    }
    if (!this.supportProbe) {
      this.supportProbe = firstValueFrom(
        this.http.get<{ archiveOnlyBatch?: boolean; maxBatch?: number }>(
          this.url('/pgcr/batch/archive-status'),
          { headers: this.headers() }
        )
      )
        .then(body => {
          const supported = body?.archiveOnlyBatch === true;
          const max = Number(body?.maxBatch);
          return {
            supported,
            maxBatch: Number.isFinite(max) && max > 0 ? Math.min(max, DEFAULT_MAX_BATCH) : DEFAULT_MAX_BATCH,
          };
        })
        .catch(() => ({ supported: false, maxBatch: DEFAULT_MAX_BATCH }));
    }
    return this.supportProbe;
  }

  /**
   * Read many PGCRs from the archive in archive-only batches.
   * - found: converted to the Bungie body shape.
   * - missing: returned in toBungie.
   * - timedOut: retried once, carried into the next batch; if it times out again, toBungie.
   * - 429/503 on the batch itself: wait Retry-After (bounded) and retry; if still throttled,
   *   the ids go to Bungie rather than being dropped.
   */
  async fetchArchiveOnly(
    instanceIds: string[],
    game: PgcrGame,
    opts?: { isStale?: () => boolean }
  ): Promise<ArchiveOnlyBatchOutcome> {
    const out: ArchiveOnlyBatchOutcome = { supported: false, cancelled: false, found: new Map(), toBungie: [] };
    const ids = Array.from(new Set(instanceIds.map(id => String(id)).filter(id => /^\d+$/.test(id))));
    const gen = this.generation;
    const stale = () => this.generation !== gen || !!opts?.isStale?.();
    const support = await this.probeSupport();
    if (!support.supported) {
      return out;
    }
    out.supported = true;
    this.claimSlots(game, ids);
    if (stale()) {
      out.cancelled = true;
      this.releaseSlots(game, ids, { state: 'released' });
      return out;
    }

    const retried = new Set<string>();
    const claimed = new Set(ids);
    let carry: string[] = [];
    let cursor = 0;
    const size = support.maxBatch;

    while (cursor < ids.length || carry.length > 0) {
      if (stale()) {
        out.cancelled = true;
        this.releaseSlots(game, claimed, { state: 'released' });
        return out;
      }
      const room = Math.max(0, size - carry.length);
      const fresh = ids.slice(cursor, cursor + room).filter(id => !carry.includes(id));
      cursor += room;
      const chunk = [...carry, ...fresh];
      carry = [];
      if (chunk.length === 0) {
        continue;
      }
      const isLast = cursor >= ids.length;

      const res = await this.postBatchWithThrottleRetry(chunk, game, stale);
      if (stale()) {
        out.cancelled = true;
        this.releaseSlots(game, claimed, { state: 'released' });
        return out;
      }
      if (res.kind === 'unsupported') {
        // Endpoint disappeared (e.g. rollback mid-session): let the caller use today's path.
        out.supported = false;
        out.found.clear();
        out.toBungie = [];
        this.releaseSlots(game, claimed, { state: 'released' });
        return out;
      }
      if (res.kind === 'failed') {
        // Could not read this chunk from the archive; the existing fallback handles it.
        for (const id of chunk) {
          if (!out.found.has(id)) out.toBungie.push(id);
        }
        this.releaseSlots(game, chunk, { state: 'released' });
        continue;
      }
      const body = res.body;
      const found = body.found || {};
      for (const id of chunk) {
        const lite = found[id];
        const shaped = lite ? pgcrLiteToBungieShape(lite as any) : null;
        if (shaped) {
          out.found.set(id, shaped);
          // Share the archive body with single lookups waiting on this id.
          this.settleSlot(game, id, { state: 'found', body: shaped });
        }
      }
      const timedOut = new Set((body.timedOut || []).map(String));
      const missing = new Set((body.missing || []).map(String));
      for (const id of chunk) {
        if (out.found.has(id)) continue;
        if (timedOut.has(id)) {
          if (!retried.has(id)) {
            retried.add(id);
            carry.push(id);
            continue;
          }
          out.toBungie.push(id);
          continue;
        }
        if (missing.has(id)) {
          out.toBungie.push(id);
          continue;
        }
        // Not reported at all: treat like a miss.
        out.toBungie.push(id);
      }
      if (isLast && carry.length > 0) {
        // Timed-out ids from the final chunk get one more batch of their own.
        continue;
      }
    }
    // Anything the batch could not supply is absent for waiting single lookups: they use Bungie.
    this.releaseSlots(game, claimed, { state: 'absent' });
    return out;
  }

  private async postBatchWithThrottleRetry(
    chunk: string[],
    game: PgcrGame,
    stale: () => boolean
  ): Promise<
    | { kind: 'ok'; body: ArchiveOnlyBatchBody }
    | { kind: 'failed' }
    | { kind: 'unsupported' }
  > {
    for (let attempt = 0; attempt <= MAX_THROTTLE_RETRIES; attempt++) {
      if (stale()) return { kind: 'failed' };
      await this.acquireBatchSlot();
      try {
        const body = await firstValueFrom(
          this.http.post<ArchiveOnlyBatchBody>(
            this.url('/pgcr/batch'),
            { instanceIds: chunk, game, archiveOnly: true },
            { headers: this.headers(), params: { format: 'lite' } }
          )
        );
        if (!body || body.archiveOnly !== true || typeof body.found !== 'object') {
          return { kind: 'unsupported' };
        }
        if (body.game && body.game !== game) {
          return { kind: 'failed' };
        }
        return { kind: 'ok', body };
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status === 400 || status === 404 || status === 405) {
          return { kind: 'unsupported' };
        }
        if (status === 429 || status === 503) {
          if (attempt < MAX_THROTTLE_RETRIES) {
            await this.sleep(this.retryAfterMs(err, attempt));
            continue;
          }
        }
        return { kind: 'failed' };
      } finally {
        this.releaseBatchSlot();
      }
    }
    return { kind: 'failed' };
  }

  private retryAfterMs(err: unknown, attempt: number): number {
    const headers = (err as { headers?: { get?: (n: string) => string | null } })?.headers;
    const raw = headers && typeof headers.get === 'function' ? headers.get('Retry-After') : null;
    if (raw && /^\d+(\.\d+)?$/.test(raw.trim())) {
      return Math.min(Math.ceil(Number(raw.trim()) * 1000), MAX_THROTTLE_WAIT_MS);
    }
    return Math.min(1000 * Math.pow(2, attempt), 8000);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
  }
}
