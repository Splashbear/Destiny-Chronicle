import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ArchivePgcrBatchService } from './archive-pgcr-batch.service';
import { environment } from '../../../environments/environment';

function lite(id: string, game: 'D1' | 'D2' = 'D2') {
  return {
    game,
    activityDetails: { instanceId: id, period: '2024-01-01T00:00:00Z', mode: 4, referenceId: 1 },
    entries: [{ player: { destinyUserInfo: { membershipId: '1' } } }],
  };
}

function ids(n: number, start = 1000): string[] {
  return Array.from({ length: n }, (_, i) => String(start + i));
}

describe('ArchivePgcrBatchService', () => {
  let service: ArchivePgcrBatchService;
  let httpMock: HttpTestingController;
  const prevUse = environment.useExternalPgcr;
  const prevRoot = environment.pgcrApiRoot;

  beforeEach(() => {
    (environment as any).useExternalPgcr = true;
    (environment as any).pgcrApiRoot = '/dc-archive';
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [ArchivePgcrBatchService],
    });
    service = TestBed.inject(ArchivePgcrBatchService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    (environment as any).useExternalPgcr = prevUse;
    (environment as any).pgcrApiRoot = prevRoot;
  });

  const tick = () => new Promise(r => setTimeout(r, 0));

  function expectStatus() {
    return httpMock.expectOne(r => r.url === '/dc-archive/pgcr/batch/archive-status');
  }
  function expectBatch() {
    return httpMock.expectOne(r => r.url === '/dc-archive/pgcr/batch' && r.method === 'POST');
  }

  it('reports unsupported when the API is an older release (400)', async () => {
    const p = service.fetchArchiveOnly(['1', '2'], 'D2');
    await tick();
    expectStatus().flush({ error: 'Invalid instanceId' }, { status: 400, statusText: 'Bad Request' });
    const out = await p;
    expect(out.supported).toBe(false);
    httpMock.expectNone(r => r.url === '/dc-archive/pgcr/batch');
  });

  it('chunks ids into batches of at most 50 and sends archiveOnly with the game', async () => {
    const all = ids(120);
    const p = service.fetchArchiveOnly(all, 'D1');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    const sizes: number[] = [];
    for (let i = 0; i < 3; i++) {
      await tick();
      const req = expectBatch();
      expect(req.request.body.archiveOnly).toBe(true);
      expect(req.request.body.game).toBe('D1');
      const chunk: string[] = req.request.body.instanceIds;
      sizes.push(chunk.length);
      req.flush({ game: 'D1', archiveOnly: true, found: Object.fromEntries(chunk.map(id => [id, lite(id, 'D1')])), missing: [], timedOut: [] });
    }
    const out = await p;
    expect(sizes).toEqual([50, 50, 20]);
    expect(out.supported).toBe(true);
    expect(out.found.size).toBe(120);
    expect(out.toBungie).toEqual([]);
    expect((out.found.get('1000') as any).activityDetails.instanceId).toBe('1000');
  });

  it('sends missing ids to the Bungie fallback list', async () => {
    const p = service.fetchArchiveOnly(['1', '2', '3'], 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    await tick();
    expectBatch().flush({ game: 'D2', archiveOnly: true, found: { '1': lite('1') }, missing: ['2', '3'], timedOut: [] });
    const out = await p;
    expect([...out.found.keys()]).toEqual(['1']);
    expect(out.toBungie.sort()).toEqual(['2', '3']);
  });

  it('retries timed-out ids once in the next batch, then sends them to Bungie', async () => {
    const all = ids(60);
    const p = service.fetchArchiveOnly(all, 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    await tick();
    const first = expectBatch();
    const c1: string[] = first.request.body.instanceIds;
    first.flush({
      game: 'D2',
      archiveOnly: true,
      found: Object.fromEntries(c1.filter(id => id !== '1005' && id !== '1006').map(id => [id, lite(id)])),
      missing: [],
      timedOut: ['1005', '1006'],
    });
    await tick();
    const second = expectBatch();
    const c2: string[] = second.request.body.instanceIds;
    expect(c2).toContain('1005');
    expect(c2).toContain('1006');
    second.flush({
      game: 'D2',
      archiveOnly: true,
      found: Object.fromEntries(c2.filter(id => id !== '1006').map(id => [id, lite(id)])),
      missing: [],
      timedOut: ['1006'],
    });
    const out = await p;
    expect(out.found.has('1005')).toBe(true);
    expect(out.found.has('1006')).toBe(false);
    expect(out.toBungie).toEqual(['1006']);
    httpMock.expectNone(r => r.url === '/dc-archive/pgcr/batch');
  });

  it('retries timed-out ids from the last chunk in one extra batch', async () => {
    const p = service.fetchArchiveOnly(['1', '2'], 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    await tick();
    expectBatch().flush({ game: 'D2', archiveOnly: true, found: { '1': lite('1') }, missing: [], timedOut: ['2'] });
    await tick();
    const retry = expectBatch();
    expect(retry.request.body.instanceIds).toEqual(['2']);
    retry.flush({ game: 'D2', archiveOnly: true, found: { '2': lite('2') }, missing: [], timedOut: [] });
    const out = await p;
    expect(out.found.size).toBe(2);
  });

  it('waits for Retry-After on a throttled batch and does not drop its ids', async () => {
    const p = service.fetchArchiveOnly(['1', '2'], 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    await tick();
    expectBatch().flush({ error: 'rate' }, { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '0' } });
    await new Promise(r => setTimeout(r, 20));
    expectBatch().flush({ game: 'D2', archiveOnly: true, found: { '1': lite('1') }, missing: ['2'], timedOut: [] });
    const out = await p;
    expect(out.found.has('1')).toBe(true);
    expect(out.toBungie).toEqual(['2']);
  });

  it('hands a batch that stays throttled to the Bungie fallback instead of dropping it', async () => {
    const p = service.fetchArchiveOnly(['1', '2'], 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    for (let i = 0; i < 5; i++) {
      await new Promise(r => setTimeout(r, 20));
      expectBatch().flush({ error: 'rate' }, { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '0' } });
    }
    const out = await p;
    expect(out.supported).toBe(true);
    expect(out.toBungie.sort()).toEqual(['1', '2']);
  });

  it('stops and reports cancelled when the lookup changes mid-scan', async () => {
    service.noteLookup([{ game: 'D2', membershipType: 3, membershipId: 'a' }]);
    const all = ids(120);
    const p = service.fetchArchiveOnly(all, 'D2');
    await tick();
    expectStatus().flush({ archiveOnlyBatch: true, maxBatch: 50 });
    await tick();
    const first = expectBatch();
    service.noteLookup([{ game: 'D2', membershipType: 3, membershipId: 'b' }]);
    const c1: string[] = first.request.body.instanceIds;
    first.flush({ game: 'D2', archiveOnly: true, found: Object.fromEntries(c1.map(id => [id, lite(id)])), missing: [], timedOut: [] });
    const out = await p;
    expect(out.cancelled).toBe(true);
    httpMock.expectNone(r => r.url === '/dc-archive/pgcr/batch');
  });

  it('does not treat re-setting the same accounts as a lookup change', () => {
    service.noteLookup([{ game: 'D2', membershipType: 3, membershipId: 'a' }]);
    const g = service.currentGeneration();
    service.noteLookup([{ game: 'D2', membershipType: 3, membershipId: 'a' }]);
    expect(service.currentGeneration()).toBe(g);
  });
});
