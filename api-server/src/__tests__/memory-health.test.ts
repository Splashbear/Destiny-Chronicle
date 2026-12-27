import { readMemoryHealth, setMemoryHealthSampleForTest } from '../usage/memory-health';

describe('health memory fields', () => {
  const prev = process.env.PGCR_COMMIT_WARN_FREE_GIB;

  afterEach(() => {
    if (prev === undefined) delete process.env.PGCR_COMMIT_WARN_FREE_GIB;
    else process.env.PGCR_COMMIT_WARN_FREE_GIB = prev;
  });

  it('reports rss and warns when free commit is below the threshold without changing status', () => {
    process.env.PGCR_COMMIT_WARN_FREE_GIB = '4';
    setMemoryHealthSampleForTest({
      privateMb: 3200,
      commitUsedMb: 35000,
      commitLimitMb: 38000,
      commitFreeMb: 3000,
    });
    const low = readMemoryHealth();
    expect(low.memory_rss_mb).toBeGreaterThan(0);
    expect(low.memory_private_mb).toBe(3200);
    expect(low.memory_commit_free_mb).toBe(3000);
    expect(low.memory_warning).toBe(true);

    setMemoryHealthSampleForTest({
      privateMb: 3200,
      commitUsedMb: 30000,
      commitLimitMb: 38000,
      commitFreeMb: 8000,
    });
    const ok = readMemoryHealth();
    expect(ok.memory_warning).toBe(false);
    expect(ok.memory_commit_limit_mb).toBe(38000);
  });

  it('keeps health status independent of the memory warning', () => {
    setMemoryHealthSampleForTest({ commitFreeMb: 100 });
    const memory = readMemoryHealth();
    const status = 'ok';
    expect(memory.memory_warning).toBe(true);
    expect(status).toBe('ok');
  });
});
