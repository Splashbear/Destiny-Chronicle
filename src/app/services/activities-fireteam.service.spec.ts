import { ActivitiesFireteamService } from './activities-fireteam.service';

describe('ActivitiesFireteamService', () => {
  const store: Record<string, string> = {};
  const memoryStorage = {
    getItem(k: string) {
      return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
    },
    setItem(k: string, v: string) {
      store[k] = String(v);
    },
    removeItem(k: string) {
      delete store[k];
    },
    clear() {
      for (const k of Object.keys(store)) delete store[k];
    },
    key() {
      return null;
    },
    get length() {
      return Object.keys(store).length;
    },
  };

  beforeEach(() => {
    memoryStorage.clear();
    (globalThis as any).localStorage = memoryStorage;
  });

  it('defaults off when the key is missing', () => {
    expect(new ActivitiesFireteamService().enabled()).toBe(false);
  });

  it('restores on when dc-activities-fireteam is 1', () => {
    store['dc-activities-fireteam'] = '1';
    expect(new ActivitiesFireteamService().enabled()).toBe(true);
  });

  it('persists toggle as 1 / 0', () => {
    const s = new ActivitiesFireteamService();
    s.setEnabled(true);
    expect(store['dc-activities-fireteam']).toBe('1');
    s.setEnabled(false);
    expect(store['dc-activities-fireteam']).toBe('0');
  });
});
