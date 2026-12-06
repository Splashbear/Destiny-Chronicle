import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'dc-activities-fireteam';

/**
 * Optional Fireteam line on Activities / On This Day.
 * Default off. Persisted like Text view (`dc-text-view`) but with no URL param.
 */
@Injectable({ providedIn: 'root' })
export class ActivitiesFireteamService {
  readonly enabled = signal(false);

  constructor() {
    try {
      this.enabled.set(localStorage.getItem(STORAGE_KEY) === '1');
    } catch {
      this.enabled.set(false);
    }
  }

  toggle(): void {
    this.setEnabled(!this.enabled());
  }

  setEnabled(on: boolean): void {
    this.enabled.set(!!on);
    this.persist();
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, this.enabled() ? '1' : '0');
    } catch {
      // Private browsing can block storage; stay in-memory only.
    }
  }
}
