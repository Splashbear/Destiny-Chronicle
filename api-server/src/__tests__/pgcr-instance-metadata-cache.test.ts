import { spawnSync } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import { ArchiveService } from '../services/archive.service';
import { buildInstanceIndex } from '../utils/instance-index-builder';
import { fingerprintRoot } from '../utils/root-fingerprint';
import { endBucketReadTrace, type BucketReadTrace } from '../utils/instance-lookup-diagnostics';

jest.setTimeout(60_000);

const INSTANCE = '17309999998';
const q = (p: string) => p.replace(/\\/g, '/');

interface Internals {
  db?: Database;
  instanceDb?: Database;
  pwActDb?: Database;
  rootRangeCachePath: string;
  resetInstanceDuckDb: (reason: string) => Promise<void>;
  instanceLookupDiagnostics: Map<string, BucketReadTrace> | null;
}

describe('instance lookup metadata cache and root-scan diagnostics', () => {
  let tmp: string;
  let root: string;
  let lean: string;
  let db: Database;
  let svc: ArchiveService;
  let internal: Internals;

  const bucketFile = (bucket: number) => path.join(root, `mid_bucket=${bucket}`, 'instances.parquet');

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-metadata-cache-'));
    db = await Database.create(':memory:');
    // A directory beginning with a valid JSON escape must still be read as a raw Windows path.
    root = path.join(tmp, 'new', 'hi_detail_17_1731B');
    const select = (bucket: number) => `
      SELECT CAST(${INSTANCE} AS BIGINT) + CAST(i AS BIGINT) AS instance_id,
             '2025-03-16 21:43:05' AS period,
             1::UINTEGER AS activity_hash,
             1::SMALLINT AS mode,
             CAST(1000 + ${bucket} AS VARCHAR) AS membership_id,
             CAST(i AS VARCHAR) AS character_id,
             true AS completed,
             0::INTEGER AS deaths,
             600::INTEGER AS duration_seconds,
             'D2' AS game
      FROM range(4096) t(i)`;
    for (const bucket of [0, 1, 2]) {
      await fs.mkdir(path.dirname(bucketFile(bucket)), { recursive: true });
      const data = bucket === 2
        ? `SELECT * FROM (${select(bucket)}) WHERE instance_id <> ${INSTANCE}`
        : select(bucket);
      await db.all(`COPY (${data}) TO '${q(bucketFile(bucket))}' (FORMAT PARQUET, ROW_GROUP_SIZE 2048)`);
    }
    lean = path.join(tmp, 'lean.parquet');
    await db.all(`COPY (SELECT * FROM (${select(0)}) WHERE false) TO '${q(lean)}' (FORMAT PARQUET)`);
    // No instance index: lookups use the root-scan path.
    svc = new ArchiveService(lean, '', '', '', '', root, true, '', false, '', []);
    // Functional lookup test; deadline behavior is covered by the manual-clock tests.
    (svc as unknown as { instanceLookupTimeoutMs: number }).instanceLookupTimeoutMs = 10_000;
    internal = svc as unknown as Internals;
    internal.rootRangeCachePath = '';
    await svc.initialize();
    await svc.refreshGapRootRanges();
  });

  afterAll(async () => {
    await db?.close().catch(() => undefined);
    await svc?.refreshGapRootRanges().catch(() => undefined);
    await svc?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  const cacheSetting = async (database: Database | undefined): Promise<string> => {
    if (!database) throw new Error('Instance DuckDB is missing');
    const rows = await database.all("SELECT current_setting('parquet_metadata_cache') AS enabled");
    return String(rows[0].enabled);
  };

  it('keeps the parquet metadata cache off, including after the instance DB is reset', async () => {
    const first = internal.instanceDb;
    expect(await cacheSetting(first)).toBe('false');
    const before = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(before).toHaveLength(2);

    await internal.resetInstanceDuckDb('timeout');
    expect(internal.instanceDb).not.toBe(first);
    expect(await cacheSetting(internal.instanceDb)).toBe('false');

    const after = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(after.map((r) => JSON.stringify(r)).sort()).toEqual(before.map((r) => JSON.stringify(r)).sort());

    // Lazy recreation after losing the handle uses the same settings.
    const previous = internal.instanceDb;
    internal.instanceDb = undefined;
    await previous?.close();
    const again = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(await cacheSetting(internal.instanceDb)).toBe('false');
    expect(again).toHaveLength(2);
  });

  it('summarizes a root scan', async () => {
    expect(svc.describeGapRootIndexes()).toEqual([
      { root: 'hi_detail_17_1731B', indexActive: false, bands: 0 },
    ]);
    svc.enableInstanceLookupDiagnostics();
    const rows = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(rows).toHaveLength(2);
    const diagnostics = await svc.getInstanceLookupDiagnostics(INSTANCE);
    expect(diagnostics.map((d) => d.bucket).sort()).toEqual(['mid_bucket=0', 'mid_bucket=1', 'mid_bucket=2']);
    for (const d of diagnostics) {
      expect(d.root).toBe('hi_detail_17_1731B');
      // Cached data may be served without a filesystem read.
      expect(d.bytesRead).toBeGreaterThanOrEqual(0);
      expect(d.rowGroupCount).toBeGreaterThan(0);
      expect(d.hitRowGroups.length).toBe(d.bucket === 'mid_bucket=2' ? 0 : 1);
    }
  });

  it('records unescaped Windows paths from filesystem logs', async () => {
    const file = bucketFile(0).replace(/\//g, '\\');
    const messages = [
      `{"fs":"LocalFileSystem","path":"${file}","op":"OPEN"}`,
      `{"fs":"LocalFileSystem","path":"${file}","op":"READ","bytes":"8","pos":"0"}`,
      `{"fs":"LocalFileSystem","path":"${file}","op":"READ","bytes":"120","pos":"8"}`,
      JSON.stringify({ fs: 'LocalFileSystem', path: q(file), op: 'READ', bytes: '4', pos: '128' }),
    ];
    const fake = {
      all: async (sql: string) =>
        sql.includes('FROM duckdb_logs') ? messages.map((message) => ({ type: 'FileSystem', message })) : [],
    } as unknown as Database;
    const traces = new Map<string, BucketReadTrace>();
    await endBucketReadTrace(fake, traces);
    expect([...traces.values()]).toEqual([
      { file: q(file), bytesRead: 132, rowGroupsRead: new Set<number>() },
    ]);
  });
});

describe.each([false, true])('parquet metadata cache invalidation (indexed=%s)', (indexed) => {
  let tmp: string;
  let svc: ArchiveService | undefined;
  let db: Database;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-metadata-invalidation-'));
    db = await Database.create(':memory:');
  });

  afterAll(async () => {
    await svc?.refreshGapRootRanges().catch(() => undefined);
    await svc?.close().catch(() => undefined);
    await db?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  it('returns rewritten rows after the root fingerprint changes and keeps the DB otherwise', async () => {
    const root = path.join(tmp, 'root');
    const file = (bucket: number) => q(path.join(root, `mid_bucket=${bucket}`, 'instances.parquet'));
    const select = (bucket: number, name: string, extra = 0) => `
      SELECT CAST(${INSTANCE} AS BIGINT) + CAST(i AS BIGINT) AS instance_id,
             '2025-03-16 21:43:05' AS period,
             1::UINTEGER AS activity_hash,
             1::SMALLINT AS mode,
             CAST(1000 + ${bucket} AS VARCHAR) AS membership_id,
             CAST(i AS VARCHAR) AS character_id,
             true AS completed,
             0::INTEGER AS deaths,
             600::INTEGER AS duration_seconds,
             'D2' AS game,
             '${name}' AS display_name
      FROM range(${2048 + extra}) t(i)`;
    for (const bucket of [0, 1]) {
      await fs.mkdir(path.dirname(file(bucket)), { recursive: true });
      await db.all(`COPY (${select(bucket, 'before')}) TO '${file(bucket)}' (FORMAT PARQUET)`);
    }
    if (indexed) await buildInstanceIndex({ root, threads: 1 });
    const lean = path.join(tmp, 'lean.parquet');
    await db.all(`COPY (SELECT * FROM (${select(0, 'before')}) WHERE false) TO '${q(lean)}' (FORMAT PARQUET)`);

    svc = new ArchiveService(lean, '', '', '', '', root, true, '', false, '', []);
    // Functional lookup test; deadline behavior is covered by the manual-clock tests.
    (svc as unknown as { instanceLookupTimeoutMs: number }).instanceLookupTimeoutMs = 10_000;
    const internal = svc as unknown as Internals;
    internal.rootRangeCachePath = '';
    await svc.initialize();
    await svc.refreshGapRootRanges();
    expect(svc.describeGapRootIndexes()[0].indexActive).toBe(indexed);

    const names = async () =>
      (await svc!.getActivitiesByInstanceId(INSTANCE, 'D2'))
        .map((r) => `${r.membership_id}:${r.display_name}`)
        .sort();
    expect(await names()).toEqual(['1000:before', '1001:before']);

    const originalDb = internal.instanceDb;
    const originalFingerprint = await fingerprintRoot(root);
    await svc.refreshGapRootRanges();
    expect(await names()).toEqual(['1000:before', '1001:before']);
    expect(internal.instanceDb).toBe(originalDb);

    const replacement = q(path.join(tmp, 'replacement.parquet'));
    await db.all(`COPY (${select(0, 'after', 100)}) TO '${replacement}' (FORMAT PARQUET)`);
    // Rewrite the existing file under the same path.
    await fs.writeFile(file(0), await fs.readFile(replacement));
    const bumped = new Date(Date.now() + 5000);
    await fs.utimes(file(0), bumped, bumped);
    const changedFingerprint = await fingerprintRoot(root);
    expect(changedFingerprint).not.toBe(originalFingerprint);
    if (indexed) {
      // The index entries are unchanged; mark the index as reloaded for the new fingerprint.
      const manifestPath = path.join(root, '_instance_index', 'manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.fingerprint = changedFingerprint;
      manifest.builtAt = bumped.toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
    }

    await svc.refreshGapRootRanges();
    expect(svc.describeGapRootIndexes()[0].indexActive).toBe(indexed);
    const freshDb = internal.instanceDb;
    expect(freshDb).toBeDefined();
    expect(freshDb).not.toBe(originalDb);
    const setting = await freshDb!.all("SELECT current_setting('parquet_metadata_cache') AS enabled");
    expect(String(setting[0].enabled)).toBe('false');
    expect(await names()).toEqual(['1000:after', '1001:before']);

    await svc.refreshGapRootRanges();
    expect(await names()).toEqual(['1000:after', '1001:before']);
    expect(internal.instanceDb).toBe(freshDb);
  });
});

describe('diag:instance-lookup command', () => {
  let tmp: string;
  let script: string;
  let calls: string;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-diag-repeat-'));
    await fs.mkdir(path.join(tmp, 'scripts'));
    await fs.mkdir(path.join(tmp, 'dist', 'utils'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'dist', 'services'), { recursive: true });
    script = path.join(tmp, 'scripts', 'diag-instance-lookup.mjs');
    calls = path.join(tmp, 'calls.txt');
    await fs.copyFile(path.join(__dirname, '..', '..', 'scripts', 'diag-instance-lookup.mjs'), script);
    await fs.writeFile(
      path.join(tmp, 'dist', 'utils', 'config.js'),
      'exports.loadConfig = () => ({ leanActivitiesPath: "lean.parquet", d1IndexRoots: [] });\n'
    );
    await fs.writeFile(
      path.join(tmp, 'dist', 'utils', 'logger.js'),
      'exports.logger = { setLevel() {}, debug() {} };\n'
    );
    await fs.writeFile(
      path.join(tmp, 'dist', 'services', 'archive.service.js'),
      `
const fs = require('fs');
const { logger } = require('../utils/logger');
exports.ArchiveService = class {
  constructor() { this.runs = 0; this.traced = 0; }
  async initialize() {}
  isAvailable() { return true; }
  async refreshGapRootRanges() {}
  describeGapRootIndexes() { return []; }
  enableInstanceLookupDiagnostics() { this.traced = 0; }
  clearInstanceMissCache() {}
  async getActivitiesByInstanceId(id, game) {
    this.runs++;
    this.traced++;
    fs.appendFileSync(process.env.DIAG_TEST_CALLS, process.pid + ' ' + id + ' ' + game + '\\n');
    if (process.env.DIAG_TEST_FAIL === 'lookup') throw new Error('lookup failed');
    logger.debug('Archive instance lookup timing', { steps: [{ step: 'rootScan', ms: this.runs }] });
    return [{}, {}];
  }
  async getInstanceLookupDiagnostics() {
    if (process.env.DIAG_TEST_FAIL === 'summary') throw new Error('summary failed');
    return [{ root: 'root', rowGroupsRead: this.traced }];
  }
};
`
    );
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  beforeEach(async () => {
    await fs.writeFile(calls, '');
  });

  async function run(args: string[], fail = '') {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DIAG_TEST_CALLS: calls, DIAG_TEST_FAIL: fail },
      timeout: 30_000,
    });
    const output = (result.stdout || '').trim();
    const reports = output
      ? output.split(/\r?\n(?=\{\r?\n)/).map((part) => JSON.parse(part) as Record<string, unknown>)
      : [];
    const recorded = (await fs.readFile(calls, 'utf8')).split(/\r?\n/).filter(Boolean);
    return { status: result.status, reports, recorded, stderr: result.stderr };
  }

  it('runs once by default', async () => {
    const result = await run([INSTANCE, 'D2']);
    expect(result.status).toBe(0);
    expect(result.recorded).toHaveLength(1);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0]).toMatchObject({ instanceId: INSTANCE, game: 'D2', rowCount: 2 });
    expect(result.reports[0]).not.toHaveProperty('run');
  });

  it.each([
    [[INSTANCE, 'D2', '--repeat', '3']],
    [['--repeat=3', INSTANCE, 'D2']],
  ])('repeats the lookup in one process and prints each run: %j', async (args) => {
    const result = await run(args);
    expect(result.status).toBe(0);
    expect(result.recorded).toHaveLength(3);
    expect(new Set(result.recorded.map((line) => line.split(' ')[0])).size).toBe(1);
    expect(result.reports).toHaveLength(3);
    result.reports.forEach((report, i) => {
      expect(report).toMatchObject({
        run: i + 1,
        instanceId: INSTANCE,
        rowCount: 2,
        wallMs: expect.any(Number),
        timing: { steps: [{ step: 'rootScan', ms: i + 1 }] },
        bucketFiles: [{ root: 'root', rowGroupsRead: 1 }],
      });
    });
  });

  it.each(['0', '-1', '1.5', 'abc', ''])('rejects invalid repeat count %j', async (value) => {
    const result = await run([INSTANCE, 'D2', '--repeat', value]);
    expect(result.status).toBe(2);
    expect(result.recorded).toHaveLength(0);
  });

  it('exits 0 and reports a summary failure when the lookup succeeded', async () => {
    const result = await run([INSTANCE, 'D2', '--repeat', '2'], 'summary');
    expect(result.status).toBe(0);
    expect(result.reports).toHaveLength(2);
    for (const report of result.reports) {
      expect(report).toMatchObject({
        rowCount: 2,
        bucketFiles: [],
        bucketDiagnosticsError: 'Could not read bucket row-group diagnostics',
      });
    }
  });

  it('still fails when the lookup itself fails', async () => {
    const result = await run([INSTANCE, 'D2'], 'lookup');
    expect(result.status).not.toBe(0);
  });
});
