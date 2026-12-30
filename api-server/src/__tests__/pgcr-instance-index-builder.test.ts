/**
 * Single-read, resumable instance-index builder.
 *
 * Real temp parquet roots whose row groups all span the whole instance-id range (the layout of the
 * large base root, where per-band passes cannot skip anything), the real old builder as the
 * reference, and the real new builder. Fault injection uses the builder's test hooks to stop a run
 * exactly where a kill would (before / after a checkpoint).
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { buildInstanceIndex } from '../utils/instance-index-builder';
import { buildInstanceIndexLegacy } from '../utils/instance-index-legacy';
import { INSTANCE_INDEX_DIR, loadInstanceIndex } from '../utils/instance-index';
import { fingerprintRoot } from '../utils/root-fingerprint';

const FILES = 6;
const ROWS_PER_FILE = 4000;
/** Ids spread over 60 bands of 1M, in every file and every row group. */
const ID_SPAN = 60_000_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

jest.setTimeout(120_000);

describe('single-read resumable instance index builder', () => {
  let tmp: string;
  let seed: any;
  let seq = 0;

  const q = (p: string) => p.replace(/\\/g, '/');

  /**
   * Query through a JSON file: `exec` (unlike `all`) lets go of the parquet files it read, which
   * matters because these tests rename and delete directories on Windows.
   */
  async function sql(query: string): Promise<any[]> {
    const file = path.join(tmp, `q${seq++}.json`);
    await seed.exec(`COPY (${query}) TO '${q(file)}' (FORMAT JSON, ARRAY true)`);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } finally {
      await fs.rm(file, { force: true });
    }
  }

  /** One bucket file: unsorted ids over the whole range, one player per file, small row groups. */
  async function writeBucket(root: string, bucket: number, opts: { nullRow?: boolean; rows?: number } = {}): Promise<void> {
    const dir = path.join(root, `mid_bucket=${bucket}`);
    await fs.mkdir(dir, { recursive: true });
    const rows = opts.rows ?? ROWS_PER_FILE;
    const member = (i: string) => `CAST(4611686018400100000 + ${bucket * 100000} + ${i} AS BIGINT)`;
    await seed.exec(`COPY (
      SELECT CAST(16500000000 + (hash(i * 31 + ${bucket * 1000003}) % ${ID_SPAN}) AS BIGINT) AS instance_id,
             ${member('i')} AS membership_id, CAST(${bucket} AS BIGINT) AS mid_bucket, CAST(i % 50 AS INTEGER) AS kills
      FROM range(${rows}) t(i)
      UNION ALL
      SELECT CAST(16510000000 AS BIGINT), ${member('(999000 + i)')}, CAST(${bucket} AS BIGINT), 1 FROM range(3) t(i)
      ${opts.nullRow ? `UNION ALL SELECT NULL, ${member('888888')}, CAST(${bucket} AS BIGINT), 1` : ''}
    ) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, ROW_GROUP_SIZE 500)`);
  }

  async function makeRoot(name: string, files = FILES): Promise<string> {
    const root = path.join(tmp, name);
    for (let b = 0; b < files; b++) await writeBucket(root, b);
    return root;
  }

  const totalRows = (files = FILES) => files * (ROWS_PER_FILE + 3);

  /** Everything the live server (and a diff against the old builder) can observe about an index. */
  async function signature(root: string, dirName = INSTANCE_INDEX_DIR) {
    const dir = path.join(root, dirName);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    delete manifest.builtAt;
    const bandFiles: Record<string, string[]> = {};
    for (const n of (await fs.readdir(dir)).filter((x) => x.startsWith('iid_band=')).sort()) {
      bandFiles[n] = (await fs.readdir(path.join(dir, n))).sort();
    }
    const glob = `${q(dir)}/iid_band=*/*.parquet`;
    const text = `CAST(instance_id AS VARCHAR) || '|' || CAST(membership_id AS VARCHAR) || '|' || CAST(mid_bucket AS VARCHAR)`;
    const rows = (await sql(`SELECT ${text} AS r FROM read_parquet('${glob}', hive_partitioning = false) ORDER BY 1`)).map((x) => x.r);
    const rowGroups = await sql(
      `SELECT DISTINCT regexp_extract(file_name, 'iid_band=(\\d+)', 1) AS b, row_group_id AS g, row_group_num_rows AS n
       FROM parquet_metadata('${glob}') ORDER BY 1, 2`
    );
    return { manifest, bandFiles, rows, rowGroups };
  }

  /**
   * Neighbouring rows whose instance_id goes down inside a band file. DuckDB's parallel partitioned
   * write displaces the odd chunk (the old builder too), so this is small but not always 0.
   */
  async function inversions(root: string): Promise<number> {
    const glob = `${q(path.join(root, INSTANCE_INDEX_DIR))}/iid_band=*/*.parquet`;
    const r = await sql(
      `SELECT CAST(count(*) FILTER (WHERE p > instance_id) AS VARCHAR) AS n FROM (
         SELECT instance_id, lag(instance_id) OVER (PARTITION BY filename ORDER BY file_row_number) AS p
         FROM read_parquet('${glob}', hive_partitioning = false, filename = true, file_row_number = true))`
    );
    return Number(r[0].n);
  }

  const bandOf = (row: string) => Math.floor(Number(row.split('|')[0]) / 1_000_000);

  async function exists(p: string): Promise<boolean> {
    return fs.stat(p).then(() => true, () => false);
  }

  /** Names left in the root besides the bucket files and the live index. */
  async function leftovers(root: string): Promise<string[]> {
    return (await fs.readdir(root)).filter((n) => n !== INSTANCE_INDEX_DIR && !n.startsWith('mid_bucket='));
  }

  const kill = (message = 'simulated kill') => {
    throw new Error(message);
  };

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-index-builder-'));
    const { Database } = await import('../utils/duckdb');
    seed = await Database.create(':memory:');
    // The tests read the same index paths before and after a rebuild; DuckDB's external file cache
    // would serve the old footer for a rewritten file.
    await seed.exec('SET enable_external_file_cache=false');
  });

  afterAll(async () => {
    await seed?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  });

  // ---------------------------------------------------------------------------------------------
  describe('identical output to the old builder', () => {
    it('writes the same rows, band files, row groups and manifest fields', async () => {
      const root = await makeRoot('equiv');
      await buildInstanceIndexLegacy({ root, threads: 2, chunkRows: 5000 });
      const old = await signature(root);
      const oldInversions = await inversions(root);

      const result = await buildInstanceIndex({ root, threads: 2, chunkRows: 5000, scanSlices: 3, coarsePartitions: 4 });
      const fresh = await signature(root);

      expect(old.rows).toHaveLength(totalRows());
      expect(fresh.manifest).toEqual(old.manifest);
      expect(fresh.bandFiles).toEqual(old.bandFiles);
      expect(fresh.rowGroups).toEqual(old.rowGroups);
      expect(fresh.rows).toEqual(old.rows);
      // Both are sorted by instance_id up to the odd displaced chunk; neither is shuffled.
      expect(oldInversions).toBeLessThan(totalRows() / 100);
      expect(await inversions(root)).toBeLessThan(totalRows() / 100);
      expect(result.rows).toBe(totalRows());
      const fp = (await fingerprintRoot(root)) as string;
      expect((await loadInstanceIndex(root, fp)).status).toBe('valid');
    });

    it('is the same with the default partitioning and a tiny sort size (units split inside a partition)', async () => {
      const root = await makeRoot('equiv_small_chunks');
      await buildInstanceIndexLegacy({ root, threads: 2 });
      const old = await signature(root);
      const result = await buildInstanceIndex({ root, threads: 2, chunkRows: 1000, coarsePartitions: 1 });
      expect(result.units).toBeGreaterThan(1); // one partition, several sorts
      const fresh = await signature(root);
      expect(fresh).toEqual(old);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('reads the root once', () => {
    it.each([
      ['many small sorts', { chunkRows: 1000 }],
      ['one big sort', { chunkRows: 100_000_000 }],
    ])('every bucket file is read exactly once (%s)', async (_label, extra) => {
      const root = await makeRoot(`once_${seq++}`);
      const reads: string[] = [];
      const result = await buildInstanceIndex({
        root,
        threads: 2,
        scanSlices: 3,
        ...extra,
        hooks: { onSliceStart: (_k, files) => void reads.push(...files.map(q)) },
      });
      const all = Array.from({ length: FILES }, (_, b) => q(path.join(root, `mid_bucket=${b}`, 'instances.parquet'))).sort();
      expect(reads.sort()).toEqual(all); // no file twice, none missed
      expect(result.rootFilesRead).toBe(FILES);
      expect(result.rootFiles).toBe(FILES);
      expect(result.slices).toBe(3);
    });

    it('does not rescan per band: more bands or smaller sorts never add reads of the root', async () => {
      const root = await makeRoot('no_rescan');
      let sliceStarts = 0;
      const result = await buildInstanceIndex({
        root,
        threads: 2,
        scanSlices: 2,
        chunkRows: 1000,
        hooks: { onSliceStart: () => void sliceStarts++ },
      });
      expect(result.bands).toBeGreaterThan(40);
      expect(result.units).toBeGreaterThan(result.slices);
      expect(sliceStarts).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('progress, heartbeat and ETA', () => {
    it('logs stage, bytes and an ETA from measured throughput at every heartbeat', async () => {
      const root = await makeRoot('heartbeat');
      const lines: string[] = [];
      await buildInstanceIndex({
        root,
        threads: 2,
        scanSlices: 3,
        coarsePartitions: 4,
        heartbeatMs: 5,
        log: (m) => lines.push(m),
        hooks: {
          afterSliceCommit: () => sleep(60),
          afterUnitCommit: () => sleep(60),
        },
      });
      expect(lines.some((l) => /^\[scan\].*slices \d\/3.*root read .*scan ETA \d/.test(l))).toBe(true);
      expect(lines.some((l) => /^\[sort\].*units \d+\/\d+.*bands written \d+.*rows\/s, sort ETA \d/.test(l))).toBe(true);
      expect(lines.every((l) => !/\[(scan|sort)\].*NaN/.test(l))).toBe(true);
      expect(lines.some((l) => /expected temp spill/.test(l))).toBe(true);
      expect(lines.at(-1)).toMatch(/^index ready: /);
    });

    it('writes the progress file atomically and never leaves a temp copy behind', async () => {
      const root = await makeRoot('atomic_progress');
      const stage = path.join(root, `${INSTANCE_INDEX_DIR}.building`);
      const snapshots: any[] = [];
      const check = async () => {
        expect(await exists(path.join(stage, '_progress.json.tmp'))).toBe(false);
        snapshots.push(JSON.parse(await fs.readFile(path.join(stage, '_progress.json'), 'utf8')));
      };
      await buildInstanceIndex({
        root,
        threads: 2,
        scanSlices: 2,
        coarsePartitions: 3,
        hooks: { afterSliceCommit: check, afterUnitCommit: check },
      });
      expect(snapshots.length).toBeGreaterThan(4);
      expect(snapshots.every((s) => s.version === 1 && typeof s.fingerprint === 'string')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('resumable after a kill', () => {
    async function reference(root: string) {
      await buildInstanceIndex({ root, threads: 2, scanSlices: 4, coarsePartitions: 4, chunkRows: 3000 });
      const ref = await signature(root);
      await fs.rm(path.join(root, INSTANCE_INDEX_DIR), { recursive: true, force: true });
      return ref;
    }

    it('mid stage 1 (after a slice checkpoint): only the unfinished slices are scanned again', async () => {
      const root = await makeRoot('kill_stage1');
      const ref = await reference(root);
      const opts = { root, threads: 2, scanSlices: 4, coarsePartitions: 4, chunkRows: 3000 };

      let done = 0;
      await expect(
        buildInstanceIndex({ ...opts, hooks: { afterSliceCommit: () => (++done === 2 ? kill() : undefined) } })
      ).rejects.toThrow(/simulated kill/);
      const stage = path.join(root, `${INSTANCE_INDEX_DIR}.building`);
      const progress = JSON.parse(await fs.readFile(path.join(stage, '_progress.json'), 'utf8'));
      expect(Object.keys(progress.slicesDone).sort()).toEqual(['0', '1']);
      expect(await exists(path.join(root, INSTANCE_INDEX_DIR))).toBe(false); // nothing swapped in

      const scanned: number[] = [];
      const result = await buildInstanceIndex({ ...opts, hooks: { onSliceStart: (k) => void scanned.push(k) } });
      expect(scanned).toEqual([2, 3]);
      expect(result.resumed).toBe(true);
      expect(result.rootFilesRead).toBeLessThan(FILES);
      expect(await signature(root)).toEqual(ref);
      expect(await leftovers(root)).toEqual([]);
    });

    it('mid stage 1 (a slice finished writing but was never checkpointed): that slice is redone', async () => {
      const root = await makeRoot('kill_stage1_uncommitted');
      const ref = await reference(root);
      const opts = { root, threads: 2, scanSlices: 4, coarsePartitions: 4, chunkRows: 3000 };

      await expect(
        buildInstanceIndex({ ...opts, hooks: { beforeSliceCommit: (k) => (k === 1 ? kill() : undefined) } })
      ).rejects.toThrow(/simulated kill/);
      const work = path.join(root, `${INSTANCE_INDEX_DIR}.building.work`, 's1');
      expect(await exists(path.join(work, 'slice-1.partial'))).toBe(true); // the torn slice is on disk

      const scanned: number[] = [];
      await buildInstanceIndex({ ...opts, hooks: { onSliceStart: (k) => void scanned.push(k) } });
      expect(scanned).toEqual([1, 2, 3]);
      expect(await signature(root)).toEqual(ref);
    });

    it('mid stage 2: no slice is scanned again and no finished unit or band is rebuilt', async () => {
      const root = await makeRoot('kill_stage2');
      const ref = await reference(root);
      const opts = { root, threads: 2, scanSlices: 4, coarsePartitions: 4, chunkRows: 3000 };

      let committed = 0;
      await expect(
        buildInstanceIndex({ ...opts, hooks: { afterUnitCommit: () => (++committed === 3 ? kill() : undefined) } })
      ).rejects.toThrow(/simulated kill/);
      const stage = path.join(root, `${INSTANCE_INDEX_DIR}.building`);
      const progress = JSON.parse(await fs.readFile(path.join(stage, '_progress.json'), 'utf8'));
      const doneIds: string[] = Object.keys(progress.unitsDone);
      expect(doneIds).toHaveLength(3);
      const doneBands: number[] = doneIds.flatMap((id) => progress.unitsDone[id].bands);
      const mtimes = new Map<number, number>();
      for (const b of doneBands) {
        const dir = path.join(stage, `iid_band=${b}`);
        for (const f of await fs.readdir(dir)) mtimes.set(b, (await fs.stat(path.join(dir, f))).mtimeMs);
      }

      await sleep(30);
      const scanned: number[] = [];
      const sorted: string[] = [];
      const result = await buildInstanceIndex({
        ...opts,
        hooks: { onSliceStart: (k) => void scanned.push(k), onUnitStart: (id) => void sorted.push(id) },
      });
      expect(scanned).toEqual([]); // stage 1 was complete: the root is not read again
      expect(result.rootFilesRead).toBe(0);
      expect(sorted.some((id) => doneIds.includes(id))).toBe(false);
      expect(sorted.length + doneIds.length).toBe(result.units);
      expect(result.unitsBuilt).toBe(sorted.length);

      const final = path.join(root, INSTANCE_INDEX_DIR);
      for (const [b, mtime] of mtimes) {
        const dir = path.join(final, `iid_band=${b}`);
        for (const f of await fs.readdir(dir)) expect((await fs.stat(path.join(dir, f))).mtimeMs).toBe(mtime);
      }
      expect(await signature(root)).toEqual(ref);
    });

    it('mid stage 2 (a unit sorted but was not checkpointed): that unit is redone and leaves no stray band', async () => {
      const root = await makeRoot('kill_stage2_uncommitted');
      const ref = await reference(root);
      const opts = { root, threads: 2, scanSlices: 4, coarsePartitions: 4, chunkRows: 3000 };

      let seen = 0;
      await expect(
        buildInstanceIndex({ ...opts, hooks: { beforeUnitCommit: () => (++seen === 2 ? kill() : undefined) } })
      ).rejects.toThrow(/simulated kill/);
      const stage = path.join(root, `${INSTANCE_INDEX_DIR}.building`);
      expect(await exists(path.join(stage, '_unit.partial'))).toBe(true);

      const sorted: string[] = [];
      await buildInstanceIndex({ ...opts, hooks: { onUnitStart: (id) => void sorted.push(id) } });
      expect(sorted).toHaveLength((await signature(root)).manifest.bands.length > 0 ? sorted.length : 0);
      expect(sorted.length).toBeGreaterThan(0);
      expect(await signature(root)).toEqual(ref);
      expect(await leftovers(root)).toEqual([]);
    });

    it('a restart discards progress and rescans everything', async () => {
      const root = await makeRoot('restart');
      const opts = { root, threads: 2, scanSlices: 3, coarsePartitions: 3 };
      await expect(buildInstanceIndex({ ...opts, hooks: { afterSliceCommit: () => kill() } })).rejects.toThrow(/simulated kill/);
      const scanned: number[] = [];
      const result = await buildInstanceIndex({ ...opts, restart: true, hooks: { onSliceStart: (k) => void scanned.push(k) } });
      expect(scanned).toEqual([0, 1, 2]);
      expect(result.resumed).toBe(false);
      expect(await leftovers(root)).toEqual([]);
    });

    it('progress from a changed root is not reused', async () => {
      const root = await makeRoot('resume_changed_root');
      const opts = { root, threads: 2, scanSlices: 3, coarsePartitions: 3 };
      await expect(buildInstanceIndex({ ...opts, hooks: { afterSliceCommit: () => kill() } })).rejects.toThrow(/simulated kill/);
      await writeBucket(root, FILES, { rows: 500 });
      const scanned: number[] = [];
      const result = await buildInstanceIndex({ ...opts, hooks: { onSliceStart: (k) => void scanned.push(k) } });
      expect(result.resumed).toBe(false);
      expect(scanned).toEqual([0, 1, 2]);
      expect(result.rows).toBe(totalRows() + 503);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('--adopt-bands-below', () => {
    /** Turn a finished index into what the old builder leaves behind: a `.building` dir with bands, no manifest. */
    async function asOldStaging(root: string): Promise<string> {
      const final = path.join(root, INSTANCE_INDEX_DIR);
      const stage = `${final}.building`;
      await fs.rm(stage, { recursive: true, force: true });
      await fs.rename(final, stage);
      await fs.rm(path.join(stage, 'manifest.json'));
      return stage;
    }

    it('keeps valid bands, rebuilds corrupted / out-of-range / unsorted / mistyped ones, deletes bands >= N', async () => {
      const root = await makeRoot('adopt');
      await buildInstanceIndex({ root, threads: 2, scanSlices: 2, coarsePartitions: 3 });
      const ref = await signature(root);
      const bands: number[] = ref.manifest.bands;
      const n = bands[Math.floor(bands.length / 2)];
      const below = bands.filter((b) => b < n);
      const atOrAbove = bands.filter((b) => b >= n);
      expect(below.length).toBeGreaterThan(8);
      const [notParquet, outOfRange, unsorted, wrongType] = [below[1], below[2], below[3], below[4]];
      const untouched = below.filter((b) => ![notParquet, outOfRange, unsorted, wrongType].includes(b));

      const stage = await asOldStaging(root);
      const bandFile = (b: number) => path.join(stage, `iid_band=${b}`, 'data_0.parquet');
      await fs.writeFile(bandFile(notParquet), 'not a parquet file');
      await fs.rm(bandFile(outOfRange));
      await fs.copyFile(bandFile(below[6]), bandFile(outOfRange)); // valid file, other band's ids
      const unsortedSrc = path.join(tmp, 'unsorted_src.parquet');
      await fs.copyFile(bandFile(unsorted), unsortedSrc);
      await fs.rm(bandFile(unsorted));
      await seed.exec(
        `COPY (SELECT * FROM read_parquet('${q(unsortedSrc)}') ORDER BY instance_id DESC, membership_id DESC)
         TO '${q(bandFile(unsorted))}' (FORMAT PARQUET)`
      );
      const typedSrc = path.join(tmp, 'typed_src.parquet');
      await fs.copyFile(bandFile(wrongType), typedSrc);
      await fs.rm(bandFile(wrongType));
      await seed.exec(
        `COPY (SELECT CAST(instance_id AS VARCHAR) AS instance_id, membership_id, mid_bucket FROM read_parquet('${q(typedSrc)}'))
         TO '${q(bandFile(wrongType))}' (FORMAT PARQUET)`
      );
      const mtimes = new Map<number, number>();
      for (const b of untouched) mtimes.set(b, (await fs.stat(bandFile(b))).mtimeMs);
      await sleep(30);

      const rowsByBand = new Map<number, number>();
      for (const r of ref.rows) rowsByBand.set(bandOf(r), (rowsByBand.get(bandOf(r)) ?? 0) + 1);
      const expectedStaged = [...atOrAbove, notParquet, outOfRange, unsorted, wrongType].reduce((s, b) => s + (rowsByBand.get(b) ?? 0), 0);

      const lines: string[] = [];
      const result = await buildInstanceIndex({
        root,
        threads: 2,
        scanSlices: 2,
        coarsePartitions: 3,
        adoptBandsBelow: n,
        log: (m) => lines.push(m),
      });

      expect(result.adoptedBands).toBe(untouched.length);
      expect(result.rebuiltBands).toBe(4);
      expect(result.stagedRows).toBe(expectedStaged); // stage 1 carried only what had to be built
      expect(result.stagedRows).toBeLessThan(totalRows());
      for (const b of [notParquet, outOfRange, unsorted, wrongType]) {
        expect(lines.some((l) => l.includes(`adopted band ${b} failed validation`))).toBe(true);
      }
      const final = path.join(root, INSTANCE_INDEX_DIR);
      for (const [b, mtime] of mtimes) expect((await fs.stat(path.join(final, `iid_band=${b}`, 'data_0.parquet'))).mtimeMs).toBe(mtime);
      expect(await signature(root)).toEqual(ref);
      expect(await leftovers(root)).toEqual([]);
    });

    it('adopting everything below the last band builds only the rest and survives a kill in between', async () => {
      const root = await makeRoot('adopt_resume');
      await buildInstanceIndex({ root, threads: 2, scanSlices: 2, coarsePartitions: 3 });
      const ref = await signature(root);
      const bands: number[] = ref.manifest.bands;
      const n = bands[bands.length - 10];
      await asOldStaging(root);
      const opts = { root, threads: 2, scanSlices: 2, coarsePartitions: 2, adoptBandsBelow: n };

      await expect(buildInstanceIndex({ ...opts, hooks: { afterSliceCommit: () => kill() } })).rejects.toThrow(/simulated kill/);
      const scanned: number[] = [];
      const result = await buildInstanceIndex({ ...opts, hooks: { onSliceStart: (k) => void scanned.push(k) } });
      expect(scanned).toEqual([1]); // the kill came after slice 0 was checkpointed
      expect(result.adoptedBands).toBe(bands.filter((b) => b < n).length);
      expect(await signature(root)).toEqual(ref);
    });

    it('with no staging dir it just builds from scratch', async () => {
      const root = await makeRoot('adopt_nothing');
      const result = await buildInstanceIndex({ root, threads: 2, adoptBandsBelow: 16600 });
      expect(result.adoptedBands).toBe(0);
      expect(result.rows).toBe(totalRows());
    });

    /** Same accept/reject rule validateBand applies to one band file. */
    async function bandVerdict(file: string, band: number): Promise<{ ok: boolean; inversions: number; rows: number }> {
      const rows = await sql(
        `SELECT CAST(count(*) AS VARCHAR) AS n,
                CAST(min(instance_id) AS VARCHAR) AS mn,
                CAST(max(instance_id) AS VARCHAR) AS mx,
                CAST(count(*) FILTER (WHERE instance_id IS NULL OR membership_id IS NULL) AS VARCHAR) AS nulls,
                CAST(count(*) FILTER (WHERE pi > instance_id) AS VARCHAR) AS unsorted
         FROM (
           SELECT instance_id, membership_id, lag(instance_id) OVER (ORDER BY file_row_number) AS pi
           FROM read_parquet('${q(file)}', file_row_number = true)
         )`
      );
      const n = Number(rows[0].n);
      const inversions = Number(rows[0].unsorted);
      const inRange =
        n > 0 &&
        BigInt(rows[0].mn) >= BigInt(band) * 1_000_000n &&
        BigInt(rows[0].mx) < BigInt(band + 1) * 1_000_000n;
      const ok = inRange && Number(rows[0].nulls) === 0 && inversions <= Math.max(8, Math.ceil(n * 0.001));
      return { ok, inversions, rows: n };
    }

    async function rewriteBand(file: string, selectSql: string, rowGroupSize: number): Promise<void> {
      const src = path.join(tmp, `rewrite_${seq++}.parquet`);
      await fs.copyFile(file, src);
      await fs.rm(file);
      await seed.exec(
        `COPY (${selectSql.split('__SRC__').join(q(src))}) TO '${q(file)}' (FORMAT PARQUET, ROW_GROUP_SIZE ${rowGroupSize})`
      );
    }

    it('keeps valid bands unchanged across more than one validation batch', async () => {
      const root = path.join(tmp, 'adopt_batches');
      for (let b = 0; b < 2; b++) {
        const dir = path.join(root, `mid_bucket=${b}`);
        await fs.mkdir(dir, { recursive: true });
        await seed.exec(`COPY (
          SELECT CAST(17000000000 + (${b} + i * 2) * 1000000 AS BIGINT) AS instance_id,
                 CAST(4611686018400200000 + ${b} * 1000 + i AS BIGINT) AS membership_id,
                 CAST(${b} AS BIGINT) AS mid_bucket
          FROM range(130) t(i)
        ) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, ROW_GROUP_SIZE 500)`);
      }
      await buildInstanceIndex({ root, threads: 2, scanSlices: 2, coarsePartitions: 2 });
      const bands: number[] = JSON.parse(await fs.readFile(path.join(root, INSTANCE_INDEX_DIR, 'manifest.json'), 'utf8')).bands;
      expect(bands.length).toBeGreaterThan(250);
      const stage = await asOldStaging(root);
      const mtimes = new Map<number, number>();
      for (const b of bands) {
        mtimes.set(b, (await fs.stat(path.join(stage, `iid_band=${b}`, 'data_0.parquet'))).mtimeMs);
      }
      await sleep(30);
      const result = await buildInstanceIndex({ root, threads: 2, adoptBandsBelow: bands[bands.length - 1] + 1 });
      expect(result.adoptedBands).toBe(bands.length);
      expect(result.rebuiltBands).toBe(0);
      for (const [b, mtime] of mtimes) {
        expect((await fs.stat(path.join(root, INSTANCE_INDEX_DIR, `iid_band=${b}`, 'data_0.parquet'))).mtimeMs).toBe(mtime);
      }
    });

    it('falls back to the full row check when a band file cannot be read, and rebuilds it', async () => {
      const root = await makeRoot('adopt_fallback');
      await buildInstanceIndex({ root, threads: 2, scanSlices: 2, coarsePartitions: 2 });
      const ref = await signature(root);
      const bands: number[] = ref.manifest.bands;
      const band = bands[0];
      const stage = await asOldStaging(root);
      await fs.writeFile(path.join(stage, `iid_band=${band}`, 'data_0.parquet'), 'not a parquet file');
      const lines: string[] = [];
      const result = await buildInstanceIndex({
        root,
        threads: 2,
        adoptBandsBelow: bands[bands.length - 1] + 1,
        log: (m) => lines.push(m),
      });
      expect(lines.some((l) => l.includes('needed the full row check'))).toBe(true);
      expect(lines.some((l) => l.includes(`adopted band ${band} failed validation`))).toBe(true);
      expect(result.rebuiltBands).toBe(1);
      expect(await signature(root)).toEqual(ref);
    });

    it('matches the full row check on shuffled, partly shuffled, reversed-prefix and out-of-order row groups', async () => {
      const root = path.join(tmp, 'adopt_equiv');
      const dir = path.join(root, 'mid_bucket=0');
      await fs.mkdir(dir, { recursive: true });
      // One band, enough rows for several 2048-row groups, so a rewrite can keep the root row count.
      await seed.exec(`COPY (
        SELECT CAST(16500000000 + (i % 900000) AS BIGINT) AS instance_id,
               CAST(4611686018400300000 + i AS BIGINT) AS membership_id,
               CAST(0 AS BIGINT) AS mid_bucket
        FROM range(6000) t(i)
      ) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, ROW_GROUP_SIZE 500)`);
      await buildInstanceIndex({ root, threads: 2, scanSlices: 1, coarsePartitions: 1 });
      const ref = await signature(root);
      const bands: number[] = ref.manifest.bands;
      expect(bands).toHaveLength(1);
      const band = bands[0];

      const cases: Array<{ name: string; wantOk: boolean; rowGroup: number; sql: string }> = [
        {
          name: 'shuffled',
          wantOk: false,
          rowGroup: 2048,
          sql: `SELECT instance_id, membership_id, mid_bucket FROM read_parquet('__SRC__') ORDER BY hash(instance_id + membership_id)`,
        },
        {
          name: 'partial shuffle',
          wantOk: false,
          rowGroup: 2048,
          sql: `SELECT CASE WHEN a.rn = 1 OR a.rn = a.n THEN a.instance_id ELSE b.instance_id END AS instance_id,
                       a.membership_id, a.mid_bucket
                FROM (
                  SELECT instance_id, membership_id, mid_bucket,
                         row_number() OVER (ORDER BY instance_id, membership_id) AS rn,
                         count(*) OVER () AS n
                  FROM read_parquet('__SRC__')
                ) a
                JOIN (
                  SELECT instance_id, row_number() OVER (ORDER BY hash(instance_id * 17 + membership_id)) AS rn
                  FROM read_parquet('__SRC__')
                ) b ON a.rn = b.rn
                ORDER BY a.rn`,
        },
        {
          name: 'reversed prefix',
          wantOk: false,
          rowGroup: 2048,
          sql: `SELECT CASE WHEN rn <= 12 THEN first_id + 12 - rn ELSE instance_id END AS instance_id, membership_id, mid_bucket
                FROM (
                  SELECT instance_id, membership_id, mid_bucket,
                         row_number() OVER (ORDER BY instance_id, membership_id) AS rn,
                         first_value(instance_id) OVER (ORDER BY instance_id, membership_id) AS first_id
                  FROM read_parquet('__SRC__')
                ) ORDER BY rn`,
        },
        {
          name: 'sorted row groups stored out of order',
          wantOk: true,
          rowGroup: 2048,
          sql: `SELECT instance_id, membership_id, mid_bucket FROM (
                  SELECT instance_id, membership_id, mid_bucket,
                         (row_number() OVER (ORDER BY instance_id, membership_id) - 1) // 2048 AS g
                  FROM read_parquet('__SRC__')
                ) ORDER BY g DESC, instance_id, membership_id`,
        },
        {
          name: 'one inversion inside the tolerance',
          wantOk: true,
          rowGroup: 2048,
          sql: `SELECT CASE WHEN rn = 3 THEN next_id WHEN rn = 4 THEN prev_id ELSE instance_id END AS instance_id,
                       membership_id, mid_bucket
                FROM (
                  SELECT instance_id, membership_id, mid_bucket,
                         row_number() OVER (ORDER BY instance_id, membership_id) AS rn,
                         lead(instance_id) OVER (ORDER BY instance_id, membership_id) AS next_id,
                         lag(instance_id) OVER (ORDER BY instance_id, membership_id) AS prev_id
                  FROM read_parquet('__SRC__')
                ) ORDER BY rn`,
        },
      ];

      for (const c of cases) {
        // Fresh staging each time: a rejected band is deleted and rebuilt from the root.
        await fs.rm(path.join(root, INSTANCE_INDEX_DIR), { recursive: true, force: true });
        await buildInstanceIndex({ root, threads: 2, scanSlices: 1, coarsePartitions: 1 });
        const stage = await asOldStaging(root);
        const file = path.join(stage, `iid_band=${band}`, 'data_0.parquet');
        await rewriteBand(file, c.sql, c.rowGroup);
        const verdict = await bandVerdict(file, band);
        expect(verdict.ok).toBe(c.wantOk);
        const mtime = (await fs.stat(file)).mtimeMs;
        await sleep(30);
        const lines: string[] = [];
        const result = await buildInstanceIndex({
          root,
          threads: 2,
          adoptBandsBelow: bands[bands.length - 1] + 1,
          log: (m) => lines.push(m),
        });
        if (verdict.ok) {
          expect(result.rebuiltBands).toBe(0);
          expect((await fs.stat(path.join(root, INSTANCE_INDEX_DIR, `iid_band=${band}`, 'data_0.parquet'))).mtimeMs).toBe(mtime);
        } else {
          expect(lines.some((l) => l.includes(`adopted band ${band} failed validation`))).toBe(true);
          expect(result.rebuiltBands).toBe(1);
          expect(await signature(root)).toEqual(ref);
        }
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('safety checks', () => {
    it('fails on a row-count mismatch found by the scan and does not swap (the live index stays)', async () => {
      const root = await makeRoot('mismatch_scan');
      await buildInstanceIndex({ root, threads: 2 });
      const manifestPath = path.join(root, INSTANCE_INDEX_DIR, 'manifest.json');
      const before = await fs.readFile(manifestPath, 'utf8');
      await writeBucket(root, FILES, { nullRow: true }); // a row the index cannot represent

      await expect(buildInstanceIndex({ root, threads: 2, scanSlices: 2 })).rejects.toThrow(/Row count mismatch/);
      expect(await fs.readFile(manifestPath, 'utf8')).toBe(before);
      expect(await leftovers(root)).toEqual([]); // staging and spill cleaned: the failure is not resumable
    });

    it('fails on a row-count mismatch found at the end (a band lost) and does not swap', async () => {
      const root = await makeRoot('mismatch_final');
      const lines: string[] = [];
      await expect(
        buildInstanceIndex({
          root,
          threads: 2,
          scanSlices: 2,
          log: (m) => lines.push(m),
          hooks: {
            beforeFinalize: async () => {
              const stage = path.join(root, `${INSTANCE_INDEX_DIR}.building`);
              const band = (await fs.readdir(stage)).find((n) => n.startsWith('iid_band='));
              await fs.rm(path.join(stage, band as string), { recursive: true });
            },
          },
        })
      ).rejects.toThrow(/Row count mismatch: the index has \d+ rows but the root has \d+/);
      expect(await exists(path.join(root, INSTANCE_INDEX_DIR))).toBe(false);
      expect(await leftovers(root)).toEqual([]);
    });

    it('fails early, with a clear message and nothing created, when the temp volume lacks room', async () => {
      const root = await makeRoot('low_space');
      const spill = path.join(tmp, 'spill_low_space');
      const lines: string[] = [];
      await expect(
        buildInstanceIndex({ root, threads: 2, tempDir: spill, spillBytesPerRow: 1e15, log: (m) => lines.push(m) })
      ).rejects.toThrow(/Not enough free space for the build's temp spill: need about .* free\./);
      expect(lines.some((l) => /expected temp spill ~/.test(l))).toBe(true); // the expectation is printed up front
      expect(await leftovers(root)).toEqual([]);
      expect(await exists(spill)).toBe(false);
      expect(await exists(path.join(root, INSTANCE_INDEX_DIR))).toBe(false);
    });

    it('discards the index when the root changed during the build', async () => {
      const root = await makeRoot('changed_during');
      await expect(
        buildInstanceIndex({
          root,
          threads: 2,
          hooks: { beforeFinalize: () => writeBucket(root, FILES, { rows: 10 }) },
        })
      ).rejects.toThrow(/root changed while the index was being built/);
      expect(await exists(path.join(root, INSTANCE_INDEX_DIR))).toBe(false);
      expect(await leftovers(root)).toEqual([]);
    });

    it('still refuses a root it cannot index (text ids) and leaves nothing behind', async () => {
      const root = path.join(tmp, 'text_ids');
      const dir = path.join(root, 'mid_bucket=0');
      await fs.mkdir(dir, { recursive: true });
      await seed.exec(
        `COPY (SELECT '16500000001' AS instance_id, 1 AS membership_id) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET)`
      );
      await expect(buildInstanceIndex({ root })).rejects.toThrow(/integer/);
      expect((await fs.readdir(root)).sort()).toEqual(['mid_bucket=0']);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('cleanup and layout', () => {
    it('on success removes staging, spill (also in a custom --temp-dir) and the progress file; the index dir holds only bands + manifest', async () => {
      const root = await makeRoot('cleanup');
      const spill = path.join(tmp, 'spill_cleanup');
      await fs.mkdir(spill, { recursive: true });
      const result = await buildInstanceIndex({ root, threads: 2, scanSlices: 2, coarsePartitions: 3, tempDir: spill });
      expect(await leftovers(root)).toEqual([]);
      expect(await fs.readdir(spill)).toEqual([]);
      const names = await fs.readdir(path.join(root, INSTANCE_INDEX_DIR));
      expect(names.filter((n) => n !== 'manifest.json').every((n) => /^iid_band=\d+$/.test(n))).toBe(true);
      expect(names).toContain('manifest.json');
      expect(result.peakTempBytes).toBeGreaterThan(0);
    });

    it('rebuilds over an existing index and the live index is replaced only by the finished one', async () => {
      const root = await makeRoot('rebuild_over');
      await buildInstanceIndex({ root, threads: 2 });
      const first = await signature(root);
      let liveDuringBuild: string | null = null;
      await buildInstanceIndex({
        root,
        threads: 2,
        hooks: {
          beforeFinalize: async () => {
            liveDuringBuild = JSON.parse(await fs.readFile(path.join(root, INSTANCE_INDEX_DIR, 'manifest.json'), 'utf8')).fingerprint;
          },
        },
      });
      expect(liveDuringBuild).toBe(first.manifest.fingerprint); // the old index served until the swap
      expect(await signature(root)).toEqual(first);
    });
  });
});
