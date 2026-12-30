/** Test-only clock: DuckDB and HTTP keep their real I/O, while lookup deadlines advance explicitly. */
export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Yield to real I/O until a condition holds. The test runner enforces the test timeout. */
export async function until(check: () => boolean, message = 'condition not reached'): Promise<void> {
  const maxTurns = 100_000;
  for (let i = 0; i < maxTurns; i++) {
    if (check()) return;
    await turn();
  }
  throw new Error(message);
}

export function lookupClock() {
  let now = Date.now();
  type Timer = { time: number; cb: (...args: any[]) => void; args: any[] };
  const timers = new Map<object, Timer>();
  const realClear = global.clearTimeout;
  const setSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((cb: any, ms = 0, ...args: any[]) => {
    const handle = {
      unref() { return handle; },
      ref() { return handle; },
      hasRef() { return true; },
      [Symbol.toPrimitive]() { return 0; },
    };
    timers.set(handle, { time: now + Math.max(0, Number(ms) || 0), cb, args });
    return handle;
  }) as any);
  const clearSpy = jest.spyOn(global, 'clearTimeout').mockImplementation(((handle: any) => {
    if (!timers.delete(handle)) realClear(handle);
  }) as any);
  const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
  let restored = false;

  async function flush() {
    for (let i = 0; i < 5; i++) await turn();
  }

  return {
    flush,
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      await flush();
      for (;;) {
        let next: [object, Timer] | undefined;
        for (const entry of timers) {
          if (!next || entry[1].time < next[1].time) next = entry;
        }
        if (!next || next[1].time > end) break;
        timers.delete(next[0]);
        now = next[1].time;
        next[1].cb(...next[1].args);
        await flush();
      }
      now = end;
      await flush();
    },
    restore(): void {
      if (restored) return;
      restored = true;
      setSpy.mockRestore();
      clearSpy.mockRestore();
      dateSpy.mockRestore();
    },
  };
}

export const CONTROLLED_SQL = 'SELECT CONTROLLED_LOOKUP_QUERY';

/**
 * Replace one SQL statement on current and future instance databases with an explicit gate.
 * The service still runs its normal queue, timeout, cancellation, and database reset logic.
 */
export function controlledQuery(svc: any, sql = CONTROLLED_SQL) {
  const started = deferred();
  let active = 0;
  let starts = 0;
  let maxActive = 0;
  const pending: Array<() => void> = [];
  const seen = new WeakSet<object>();

  const wrap = (db: any) => {
    if (!db || seen.has(db)) return db;
    seen.add(db);
    const original = db.all.bind(db);
    db.all = async (...args: any[]) => {
      if (String(args[0] ?? '') !== sql) return original(...args);
      const gate = deferred();
      active++;
      starts++;
      maxActive = Math.max(maxActive, active);
      pending.push(() => gate.resolve());
      started.resolve();
      try {
        await gate.promise;
        return [];
      } finally {
        active--;
      }
    };
    return db;
  };

  wrap(svc.instanceDb);
  const create = svc.createInstanceDb.bind(svc);
  const createSpy = jest.spyOn(svc, 'createInstanceDb').mockImplementation(async () => wrap(await create()));

  return {
    started: started.promise,
    get active() { return active; },
    get starts() { return starts; },
    get maxActive() { return maxActive; },
    releaseAll() {
      for (const release of pending.splice(0)) release();
    },
    releaseFirst() {
      pending.shift()?.();
    },
    restore() {
      createSpy.mockRestore();
    },
  };
}
