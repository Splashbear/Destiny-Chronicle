import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildD1Summary } from '../services/d1-played-with-builder';
import type { D1Job, D1PlayedWithCached, D1Progress } from '../services/d1-played-with-jobs';
import { PostArchiveStore } from '../services/post-archive';
import { currentD1Capture, type D1StoredPartner } from '../utils/d1-played-with-timing';
import { logger } from '../utils/logger';

const SELF = '4611686018427387905';
const PARTNER = '4611686018427387906';
const OTHER = '4611686018427387907';
const ARCHIVE = '4500000001';
const MOVING = '5500000001';
const BUNGIE = '6262248315';
const BUNGIE2 = '6262248316';
const NEW_ARCHIVE = '4500000002';

describe('D1 Played With progress and refresh fallback', () => {
  let tmp: string;
  let store: PostArchiveStore;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-small-fixes-'));
    store = new PostArchiveStore(path.join(tmp, 'D1'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function fixture() {
    let rootCount = 5;
    let failure: 'none' | 'null' | 'throw' = 'none';
    let failedReport = '';
    const bungieCalls: string[] = [];
    const history = [MOVING, BUNGIE, BUNGIE2];
    const progress: D1Progress[] = [];
    const activities = [ARCHIVE, MOVING].map((id) => ({
      instance_id: id, duration_seconds: 600, period: '2016-06-01T20:00:00Z', membership_type: 2,
    }));
    const cutoff = () => rootCount * 1_000_000_000;
    const pw = {
      d1ConfiguredRoots: () => Array.from({ length: rootCount }, (_, i) => 'b' + (i + 1)),
      d1CoveragePlan: (_mid: string, unique: Array<{ instanceId: string }>) => ({
        coverage: { complete: false },
        games: new Map(unique.map((g) => [
          g.instanceId, Number(g.instanceId) <= cutoff() ? 'covered:d1' : 'uncovered:above',
        ])),
      }),
      fillD1Names: async () => undefined,
      getPartners: async (_ids: string[], instances: Array<{ instanceId: string }>) => {
        const rows: D1StoredPartner[] = instances
          .filter((g) => Number(g.instanceId) <= cutoff())
          .map((g) => {
            const partner = g.instanceId === NEW_ARCHIVE ? OTHER : PARTNER;
            const period = '2016-06-01T20:00:00Z';
            return [partner, 1, 600, period, g.instanceId, period, g.instanceId];
          });
        const capture = currentD1Capture();
        if (capture) {
          capture.partners = rows;
          for (const g of instances) {
            capture.games.set(g.instanceId, Number(g.instanceId) <= cutoff() ? 'covered:d1' : 'uncovered:above');
          }
        }
        return {
          partners: rows.map((row) => ({
            membershipId: row[0], displayName: row[0] === OTHER ? 'Other' : 'Partner',
            activitiesTogether: row[1], timeTogetherSeconds: row[2],
            firstPlayedTogether: row[3], firstInstanceId: row[4],
            lastPlayedTogether: row[5], lastInstanceId: row[6],
          })),
          totalPartners: new Set(rows.map((row) => row[0])).size,
          coverage: { complete: false },
        };
      },
    };
    const bungie = {
      async get(url: string) {
        bungieCalls.push(url);
        if (url.includes('/ActivityHistory/')) {
          return {
            data: {
              activities: history.map((id) => ({
                period: '2017-03-26T20:00:00Z',
                activityDetails: { instanceId: id, mode: 4, referenceId: 1 },
                values: { timePlayedSeconds: { basic: { value: 1800 } } },
              })),
            },
          };
        }
        if (failedReport && url.includes(failedReport)) throw new Error('report unavailable');
        return {
          data: {
            period: '2017-03-26T20:00:00Z',
            activityDetails: { mode: 4, referenceId: 1 },
            entries: [
              { player: { destinyUserInfo: { membershipId: SELF, displayName: 'Self' } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'Partner' } } },
            ],
          },
        };
      },
    };
    const build = (previous?: D1PlayedWithCached) => {
      let current: D1Progress | null = null;
      const job = {
        key: 'test', membershipId: SELF, started: Date.now(), aborted: false,
        promise: Promise.resolve(), status: 'running', position: null,
        waiters: 0, signal: { aborted: false },
      } as unknown as D1Job;
      Object.defineProperty(job, 'progress', {
        get: () => current,
        set: (value: D1Progress | null) => {
          current = value;
          if (value) progress.push({ ...value });
        },
      });
      return buildD1Summary({
        archive: { getPlayerActivitiesMultiTier: async () => ({ activities }) } as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: pw.d1ConfiguredRoots().join(';'),
        caveat: 'note',
        job,
        signal: { aborted: false },
        membershipType: 2,
        previous,
        fill: {
          bungie,
          store,
          parallel: 1,
          account: async () => {
            if (failure === 'throw') throw new Error('character lookup failed');
            if (failure === 'null') return null;
            return { membershipType: 2, characterIds: ['2305843009213693952'] };
          },
        },
      });
    };
    return {
      build, bungieCalls, progress,
      expandArchive: () => {
        rootCount = 6;
        activities.push({
          instance_id: NEW_ARCHIVE, duration_seconds: 600,
          period: '2016-06-01T20:00:00Z', membership_type: 2,
        });
      },
      setRoots: (count: number) => { rootCount = count; },
      failCheck: (mode: 'none' | 'null' | 'throw') => { failure = mode; },
      failReport: (id: string) => { failedReport = id; },
    };
  }

  const counts = (s: D1PlayedWithCached) =>
    Object.fromEntries(s.partners.map((p) => [String(p.membershipId), Number(p.activitiesTogether)]));

  test('progress counts each D1 game once and advances through fetched and failed reports', async () => {
    const f = fixture();
    f.failReport(BUNGIE2);
    const result = await f.build();
    const fill = f.progress.filter((p) => p.stage === 'bungie_pgcrs');
    expect(fill.length).toBeGreaterThan(1);
    // ARCHIVE + MOVING + BUNGIE + BUNGIE2; MOVING is in both local activities and Bungie history.
    expect(fill.every((p) => p.games === 4)).toBe(true);
    expect(result.games).toBe(4);
    expect(result.account.games).toBe(4);
    expect(fill.map((p) => p.batchesDone)).toEqual([0, 0, 1, 2, 3]);
    expect(fill[fill.length - 1]).toMatchObject({
      batchesDone: 3, batchesTotal: 3, pgcrsDone: 3, pgcrsTotal: 3,
    });

    f.failReport('');
    f.progress.length = 0;
    const refreshed = await f.build(result);
    const again = f.progress.filter((p) => p.stage === 'bungie_pgcrs');
    expect(again.map((p) => p.batchesDone)).toEqual([0, 2, 3]);
    expect(again.every((p) => p.games === 4)).toBe(true);
    expect(counts(refreshed)).toEqual({ [PARTNER]: 4 });
  });

  test.each(['null', 'throw'] as const)(
    'refresh merges new archive games when the character check returns %s',
    async (mode) => {
      const f = fixture();
      const first = await f.build();
      expect(counts(first)).toEqual({ [PARTNER]: 4 });
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      f.expandArchive();
      f.failCheck(mode);
      f.bungieCalls.length = 0;

      const refreshed = await f.build(first);
      // MOVING changes from Bungie to the archive and must still count only once.
      expect(counts(refreshed)).toEqual({ [PARTNER]: 4, [OTHER]: 1 });
      expect(refreshed.games).toBe(5);
      expect(refreshed.bungieFilled?.map((row) => row[0])).toEqual([BUNGIE, BUNGIE2]);
      expect(refreshed.coverage.bungie).toBe('unavailable');
      expect(refreshed.accountKey).toBe('D1|2|' + SELF);
      expect(refreshed.partners.find((p) => p.membershipId === PARTNER)?.displayName).toBe('Partner');
      expect(f.bungieCalls).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('D1 Played With character check failed'),
        expect.objectContaining({ game: 'D1', membershipType: 2 })
      );

      const repeated = await f.build(refreshed);
      expect(counts(repeated)).toEqual(counts(refreshed));
      expect(repeated.games).toBe(5);

      f.failCheck('none');
      const recovered = await f.build(repeated);
      expect(counts(recovered)).toEqual(counts(refreshed));
      expect(recovered.games).toBe(5);
      expect(recovered.coverage.bungie).toBe('ok');
    }
  );

  test.each([
    { name: 'one retained game', missing: [BUNGIE2] },
    { name: 'one retained and one moved game', missing: [BUNGIE2, MOVING] },
  ])('refresh keeps the previous partner list when $name is missing from the store', async ({ missing }) => {
    const f = fixture();
    const first = await f.build();
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    f.expandArchive(); // MOVING moves from Bungie into the archive.
    f.failCheck('throw');
    f.bungieCalls.length = 0;
    for (const id of missing) fs.rmSync(store.file(id));

    const refreshed = await f.build(first);
    expect(refreshed.partners).toEqual(first.partners);
    expect(counts(refreshed)).toEqual({ [PARTNER]: 4 });
    expect(refreshed.games).toBe(first.games);
    expect(refreshed.bungieFilled).toEqual(first.bungieFilled);
    expect(refreshed.coverage).toMatchObject({ complete: false, bungie: 'unavailable' });
    expect(f.bungieCalls).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('keeping the previous partner list'),
      expect.objectContaining({ game: 'D1', membershipType: 2 })
    );

    // The next successful check still incorporates the newly covered archive games once.
    f.failCheck('none');
    const recovered = await f.build(refreshed);
    const full = await f.build();
    expect(counts(recovered)).toEqual({ [PARTNER]: 4, [OTHER]: 1 });
    expect(recovered.games).toBe(full.games);
  });

  test.each(['Bungie to archive', 'archive to Bungie'] as const)(
    'refresh game count matches a full rebuild when one game moves from %s',
    async (direction) => {
      const f = fixture();
      jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      if (direction === 'archive to Bungie') {
        f.setRoots(6);
        // MOVING is still kept in the Bungie cache from an earlier fill.
        const earlier = await fixture().build();
        expect(earlier.bungieFilled?.map((row) => row[0])).toContain(MOVING);
      }
      const first = await f.build();
      expect(first.bungieFilled?.map((row) => row[0])).toEqual(
        direction === 'Bungie to archive' ? [MOVING, BUNGIE, BUNGIE2] : [BUNGIE, BUNGIE2]
      );

      f.setRoots(direction === 'Bungie to archive' ? 6 : 5);
      f.failCheck('throw');
      f.bungieCalls.length = 0;
      const refreshed = await f.build(first);
      expect(f.bungieCalls).toEqual([]);
      expect(refreshed.coverage.bungie).toBe('unavailable');

      f.failCheck('none');
      const full = await f.build();
      expect(full.games).toBe(4);
      expect(refreshed.games).toBe(full.games);
      expect(refreshed.account.games).toBe(full.account.games);
      expect(refreshed.bungieFilled?.map((row) => row[0]).sort()).toEqual(full.bungieFilled?.map((row) => row[0]).sort());
      // ARCHIVE, MOVING, BUNGIE and BUNGIE2 each contribute once.
      expect(counts(refreshed)).toEqual({ [PARTNER]: 4 });
    }
  );
});
