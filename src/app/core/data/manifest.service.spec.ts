import '@angular/compiler';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject } from 'rxjs';
import { DestinyManifestService } from './manifest.service';

function delay(ms: number): Promise<string> {
  return new Promise(resolve => setTimeout(() => resolve('timeout'), ms));
}

function makeService(http: { get: jasmine.Spy }) {
  const d1 = { injectDefinitionsFromApi: () => undefined, getActivityName: () => 'Unknown Activity', getActivityIcon: () => '', findActivityHashesByExactName: () => [] };
  const locale = { culture: 'en', setAvailableCultures: () => undefined };
  const cache = {
    manifestComponentKey: () => 'k',
    getManifestData: async () => null,
    cacheManifestData: async () => undefined,
  };
  const assetUrl = { resolve: (p: string) => p };
  const archiveRuntime = { isOfflineMode: false, allowLiveApi: true };
  return new DestinyManifestService(http as any, d1 as any, locale as any, cache as any, assetUrl as any, archiveRuntime as any);
}

describe('DestinyManifestService.whenLoaded', () => {
  it('settles after a finished manifest HTTP failure instead of waiting forever for true', async () => {
    const get$ = new Subject<unknown>();
    const http = { get: jasmine.createSpy('get').and.returnValue(get$) };
    const warn = spyOn(console, 'warn');
    const svc = makeService(http);

    const outcome = Promise.race([svc.whenLoaded().then(() => 'settled' as const), delay(800)]);
    get$.error(new HttpErrorResponse({ status: 500, statusText: 'Internal Server Error', url: '/Platform/Destiny2/Manifest/' }));

    expect(await outcome).toBe('settled');
    expect(svc.isLoadedSync).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});

describe('DestinyManifestService.getActivityType', () => {
  it('does not classify mode 40 (Social) as crucible and keeps mode 0 + directActivityModeType 6 as patrol', () => {
    const http = { get: jasmine.createSpy('get').and.returnValue(new Subject<unknown>()) };
    const svc = makeService(http);
    svc.loadFromArchive(
      {
        '9990001': { displayProperties: { name: 'Epilogue' }, directActivityModeType: 40, activityModeTypes: [40] },
        '9990002': { displayProperties: { name: 'Tharsis Outpost' }, directActivityModeType: 6, activityModeTypes: [6] },
        '9990003': { displayProperties: { name: 'Mystery' }, directActivityModeType: 0, activityModeTypes: [] },
      },
      {}
    );

    expect(svc.getActivityType('9990001', 40, false)).not.toBe('crucible');
    expect(svc.getActivityType('9990001', 0, false)).not.toBe('crucible');
    expect(svc.getActivityType('9990002', 0, false)).toBe('patrol');
    expect(svc.getActivityType('9990003', 0, false)).toBe('other');
  });

  it('classifies Locus of Wailing Grief as dungeon even when Bungie reports Patrol mode 6', () => {
    const http = { get: jasmine.createSpy('get').and.returnValue(new Subject<unknown>()) };
    const svc = makeService(http);
    svc.loadFromArchive(
      {
        '555001': { displayProperties: { name: 'Locus of Wailing Grief' }, activityModeTypes: [6] },
      },
      {}
    );

    expect(svc.getActivityType('555001', 6, false)).toBe('dungeon');
    expect(svc.getActivityType('555001', 0, false)).toBe('dungeon');
  });

  it('resolves Seasonal Arena and Onslaught from manifest activity type hashes', () => {
    const http = { get: jasmine.createSpy('get').and.returnValue(new Subject<unknown>()) };
    const svc = makeService(http);
    svc.loadFromArchive(
      {
        '264770810': { displayProperties: { name: 'Eventide Ruins' }, activityTypeHash: 1728319841 },
        '296790207': {
          displayProperties: { name: "Widow's Court: Matchmade" },
          activityTypeHash: 2897687202,
          directActivityModeType: 86,
          activityModeTypes: [86, 7],
        },
        '244166221': {
          displayProperties: { name: "Kell's Grave" },
          activityTypeHash: 2490937569,
          directActivityModeType: 63,
          activityModeTypes: [63, 64],
        },
      },
      {}
    );

    expect(svc.getActivityType('264770810', 0, false)).toBe('seasonal arena');
    expect(svc.getActivityType('296790207', 0, false)).toBe('onslaught');
    expect(svc.getActivityType('244166221', 0, false)).toBe('gambit');
  });
});
