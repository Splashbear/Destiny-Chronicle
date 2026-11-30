import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AssetUrlService } from './asset-url.service';
import { usableBungieIconPath } from '../utils/bungie-icon-path';
import { bungieRequestUrl } from '../utils/bungie-request-url';

const STORAGE_KEY = 'dc-tyra-narrator';
/** DestinyVendorDefinition — Farm Cryptarch (Tyra Karn). */
export const TYRA_VENDOR_HASH = 1748437699;

const BUNGIE_CONTENT_PATH =
  /^\/(common\/destiny2_content|img\/destiny_content)\//i;

/**
 * Tyra Karn narrator toggle and optional official vendor icon.
 * Default on. Persisted like Text view (`dc-text-view`), key `dc-tyra-narrator`.
 * No AI. No who-viewed logging.
 */
@Injectable({ providedIn: 'root' })
export class TyraNarratorService {
  /** Signal so OnPush screens redraw when the header toggle changes. */
  readonly enabled = signal(true);
  /**
   * Resolved Bungie CDN URL for Tyra’s vendor icon, or null when unavailable.
   * Never set from wiki / fan art.
   */
  readonly iconUrl = signal<string | null>(null);

  private readonly http = inject(HttpClient);
  private readonly assetUrl = inject(AssetUrlService);
  private iconResolved = false;

  constructor() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      // Default on when unset.
      this.enabled.set(raw !== '0');
    } catch {
      this.enabled.set(true);
    }
    this.persist();
  }

  toggle(): void {
    this.setEnabled(!this.enabled());
  }

  setEnabled(on: boolean): void {
    this.enabled.set(on);
    this.persist();
    if (on) void this.ensureVendorIcon();
  }

  /**
   * Lazily resolve DestinyVendorDefinition 1748437699.
   * Only accepts Bungie content paths; otherwise stays text-only.
   */
  async ensureVendorIcon(): Promise<void> {
    if (this.iconResolved || !this.enabled()) return;
    this.iconResolved = true;
    try {
      const url = bungieRequestUrl(
        `https://www.bungie.net/Platform/Destiny2/Manifest/DestinyVendorDefinition/${TYRA_VENDOR_HASH}/`
      );
      const headers = new HttpHeaders({
        'X-API-Key': environment.bungie.API_KEY,
        Accept: 'application/json',
      });
      const body: any = await firstValueFrom(this.http.get(url, { headers }));
      if (body?.ErrorCode != null && body.ErrorCode !== 1) {
        this.iconUrl.set(null);
        return;
      }
      const def = body?.Response || body;
      const raw =
        def?.displayProperties?.icon ||
        def?.displayProperties?.originalIcon ||
        def?.vendorPortrait ||
        null;
      if (!def?.displayProperties?.hasIcon && !raw) {
        this.iconUrl.set(null);
        return;
      }
      const usable = usableBungieIconPath(raw);
      if (!usable || !BUNGIE_CONTENT_PATH.test(usable)) {
        this.iconUrl.set(null);
        return;
      }
      this.iconUrl.set(this.assetUrl.resolve(usable) || null);
    } catch {
      this.iconUrl.set(null);
    }
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, this.enabled() ? '1' : '0');
    } catch {
      /* private browsing */
    }
  }
}
