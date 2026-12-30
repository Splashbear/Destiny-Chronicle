import * as XLSX from 'xlsx';
import { ExportService } from './export.service';
import { AccomplishmentsSnapshotService } from './accomplishments-snapshot.service';
import { ArchiveSpreadsheetService } from './archive-spreadsheet.service';

describe('Spreadsheet downloads', () => {
  let blobs: Map<string, Blob>;
  let downloads: { name: string; url: string }[];
  const id = '4611686018427387904';
  const today = () => new Date().toISOString().slice(0, 10);

  beforeEach(() => {
    blobs = new Map();
    downloads = [];
    const create = URL.createObjectURL.bind(URL);
    spyOn(URL, 'createObjectURL').and.callFake((obj: Blob | MediaSource) => {
      const url = create(obj);
      if (obj instanceof Blob) blobs.set(url, obj);
      return url;
    });
    const capture = (a: HTMLAnchorElement) => downloads.push({ name: a.download, url: a.href });
    spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function (this: HTMLAnchorElement) {
      capture(this);
    });
    spyOn(HTMLAnchorElement.prototype, 'dispatchEvent').and.callFake(function (
      this: HTMLAnchorElement,
      event: Event
    ) {
      if (event.type === 'click') {
        capture(this);
        return true;
      }
      return EventTarget.prototype.dispatchEvent.call(this, event);
    });
  });

  function parse(buffer: ArrayBuffer): XLSX.WorkBook {
    const bytes = new Uint8Array(buffer);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    return XLSX.read(buffer, { type: 'array', cellStyles: true, cellNF: true });
  }

  async function downloaded(): Promise<{ name: string; wb: XLSX.WorkBook }> {
    for (let i = 0; i < 100 && downloads.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(downloads.length).toBe(1);
    const d = downloads[0];
    expect(blobs.has(d.url)).toBeTrue();
    return { name: d.name, wb: parse(await blobs.get(d.url)!.arrayBuffer()) };
  }

  const exports = () => new ExportService({} as any, {} as any, {} as any);

  it('downloads an activity workbook and keeps text that looks like a formula as text', async () => {
    await exports().downloadExcel({
      activities: [{ Activity: '=SUM(1,2)', Kills: 12, Completed: true }] as any,
    });
    const { name, wb } = await downloaded();
    expect(name).toMatch(/^destiny-chronicle-export_\d{4}-\d{2}-\d{2}T.*\.xlsx$/);
    expect(wb.SheetNames).toEqual(['Activities']);
    const ws = wb.Sheets['Activities'];
    expect(XLSX.utils.sheet_to_json(ws)).toEqual([
      { Activity: '=SUM(1,2)', Kills: 12, Completed: true },
    ]);
    expect(ws['A2'].t).toBe('s');
    expect(ws['A2'].f).toBeUndefined();
  });

  it('does not download an empty activity workbook', async () => {
    let message = '';
    try {
      await exports().downloadExcel({ activities: [] });
    } catch (e: any) {
      message = e.message;
    }
    expect(message).toBe('Workbook is empty');
    expect(downloads.length).toBe(0);
  });

  it('downloads the Breakdown summary and detail sheets', async () => {
    await exports().exportActivityBreakdownToExcel({
      summaryCards: [{ label: 'Raid', runs: 3, clears: 2, timeSeconds: 7200, clearRate: 66.66 }],
      groups: [
        {
          label: 'Raid',
          rows: [
            {
              baseName: 'Vault of Glass',
              variantName: '',
              game: 'D1',
              runs: 3,
              clears: 2,
              fails: 1,
              timeSeconds: 7200,
            },
          ],
        },
      ],
      formatTime: () => '2h 00m',
    });
    const { name, wb } = await downloaded();
    expect(name).toBe('destiny-chronicle-breakdown-' + today() + '.xlsx');
    expect(wb.SheetNames).toEqual(['Breakdown Summary', 'Breakdown Detail']);
    expect((XLSX.utils.sheet_to_json(wb.Sheets['Breakdown Summary']) as any[])[0]['Clear %']).toBe('66.7%');
    expect((XLSX.utils.sheet_to_json(wb.Sheets['Breakdown Detail']) as any[])[0].Activity).toBe('Vault of Glass');
  });

  it('downloads an Accomplishments snapshot', async () => {
    const svc = Object.create(AccomplishmentsSnapshotService.prototype);
    await svc.downloadExcel(
      [
        {
          account: 'Guardian',
          platform: 'Xbox',
          game: 'D1',
          section: 'Medals',
          mode: 'Crucible',
          subtype: '',
          name: 'First medal',
          description: 'Description',
          detail: 'Détail ✓',
        },
      ],
      '2026-12-30'
    );
    const { name, wb } = await downloaded();
    expect(name).toBe('destiny-chronicle-accomplishments-2026-12-30.xlsx');
    expect(wb.SheetNames).toEqual(['Accomplishments']);
    const row = (XLSX.utils.sheet_to_json(wb.Sheets['Accomplishments'], { defval: '' }) as any[])[0];
    expect(row.Name).toBe('First medal');
    expect(row.Detail).toBe('Détail ✓');
  });

  it('builds the eight-sheet archive with separate D1 and D2 games, links and durations', async () => {
    const svc = new ArchiveSpreadsheetService(
      {} as any,
      { getActivityCountsForScopes: async () => [], groupRowsByType: () => [] } as any,
      { getActivityName: () => 'Vault of Glass', getActivityType: () => 'Raid' } as any
    );
    spyOn<any>(svc, 'collectAllFirsts').and.resolveTo(new Map());
    const activity = (game: string, period: string) => ({
      game,
      period,
      membershipId: id,
      characterId: '2305843009264812345',
      activityDetails: { instanceId: '1234567890123456789', referenceId: 42, mode: 4 },
      values: {
        timePlayedSeconds: { basic: { value: 3600 } },
        kills: { basic: { value: 5 } },
        completed: { basic: { value: 1 } },
      },
    });
    const result = await svc.buildChronicleXlsx({
      accounts: [{ game: 'D2', membershipType: 1, membershipId: id, displayName: 'Guardian', platform: 'Xbox' } as any],
      activities: [
        activity('D2', '2026-12-29T12:00:00Z'),
        activity('D1', '2026-12-28T12:00:00Z'),
      ] as any,
      frozenAt: '2026-12-30T12:00:00Z',
    });
    expect(result.activityRows).toBe(2);
    const wb = parse(result.buffer);
    expect(wb.SheetNames).toEqual([
      'Start Here',
      'Summary',
      'Activities',
      'Firsts',
      'Raids & Dungeons',
      'Breakdown',
      'Seals',
      'On This Day',
    ]);
    const ws = wb.Sheets['Activities'];
    expect(ws['C2'].v).toBe('D2');
    expect(ws['C3'].v).toBe('D1');
    expect(ws['H2'].z).toBe('[h]:mm');
    expect(ws['H2'].v).toBeCloseTo(3600 / 86400, 8);
    expect(ws['M2'].l?.Target).toBe('https://www.bungie.net/en/PGCR/1234567890123456789');
    expect(ws['M3'].l?.Target).toBe('https://pgcr.eververse.trade/destiny1/1234567890123456789');
    expect(ws['N2'].t).toBe('s');
    expect(ws['N2'].v).toBe('1234567890123456789');
    expect(ws['P2'].v).toBe(id);
    expect(ws['!autofilter']?.ref).toBe('A1:Q3');
    expect(ws['!cols']?.[13]?.hidden).toBeTrue();
  });
});
