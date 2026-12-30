import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import { PlayedWithService } from '../services/played-with.service';

describe('Played With SQL drops D2 Social type hashes in any mode', () => {
  let tmp: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-d2-social-'));
    const L = path.join(tmp, 'legacy', 'by_iid_1m', 'iid_band=5000');
    fs.mkdirSync(L, { recursive: true });
    const db = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    await db.all(`COPY (SELECT * FROM (VALUES
      (5000000101::BIGINT, '1'::VARCHAR, 'Me', '2020-01-01T00:00:00Z', 1::TINYINT, 4::SMALLINT, 2693136602::UINTEGER),
      (5000000101, '2', 'RaidPal', '2020-01-01T00:00:00Z', 1, 4, 2693136602),
      -- Tharsis Outpost stored as patrol mode 6: excluded by the #220 hash list
      (5000000102, '1', 'Me', '2020-02-01T00:00:00Z', 1, 6, 1477356389),
      (5000000102, '8', 'HubPal', '2020-02-01T00:00:00Z', 1, 6, 1477356389),
      -- mode-0 Tharsis variant
      (5000000103, '1', 'Me', '2020-03-01T00:00:00Z', 1, 0, 4140517944),
      (5000000103, '9', 'HubPal2', '2020-03-01T00:00:00Z', 1, 0, 4140517944),
      -- unnamed social hub stored as story mode 2
      (5000000104, '1', 'Me', '2020-03-12T00:00:00Z', 1, 2, 3826922396),
      (5000000104, '7', 'HubPal3', '2020-03-12T00:00:00Z', 1, 2, 3826922396)
    ) t(instance_id, membership_id, display_name, period, team, mode, activity_hash)) TO '${q(path.join(L, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
  });

  afterAll(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may still hold parquet handles */ }
  });

  test('raid partner is kept; Tharsis partners are dropped', async () => {
    const svc = new PlayedWithService({
      legacyRoot: path.join(tmp, 'legacy', 'by_iid_1m'),
      compactRoot: path.join(tmp, 'compact', 'by_iid_1m'),
      compactDoneDir: path.join(tmp, 'compact', '_w38_state', 'done'),
      splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000,
      threads: 1,
      memoryLimit: '512MB',
    });
    const r = await svc.getPartners(['1'], [
      { instanceId: '5000000101', durationSeconds: 100 },
      { instanceId: '5000000102', durationSeconds: 50 },
      { instanceId: '5000000103', durationSeconds: 50 },
      { instanceId: '5000000104', durationSeconds: 50 },
    ], 500, undefined, 'D2');
    await svc.close();
    const ids = r.partners.map((p) => p.membershipId);
    expect(ids).toContain('2');
    expect(ids).not.toContain('8');
    expect(ids).not.toContain('9');
    expect(ids).not.toContain('7');
    expect(r.partners.find((p) => p.membershipId === '2')?.activitiesTogether).toBe(1);
  });
});
