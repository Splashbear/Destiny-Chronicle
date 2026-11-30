import { Injectable, inject, signal } from '@angular/core';
import { DestinyManifestService } from './destiny-manifest.service';

const STORAGE_KEY = 'dc-tyra-narrator';
/** DestinyVendorDefinition — Farm Cryptarch (Tyra Karn). */
export const TYRA_VENDOR_HASH = 1748437699;

/**
 * Tyra Karn narrator toggle and optional official vendor icon.
 * Default on. Persisted like Text view (`dc-text-view`), key `dc-tyra-narrator`.
 * Icon comes only from the cached DestinyManifestService vendor table — no Platform entity call.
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

  private readonly manifest = inject(DestinyManifestService);
  /** True after a definitive lookup (icon found or confirmed missing). */
  private iconLookupComplete = false;
  /** Allow one retry when the first attempt throws (manifest not ready, etc.). */
  private iconLookupFailedOnce = false;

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
   * Resolve DestinyVendorDefinition 1748437699 via the cached manifest only.
   * Text-only when missing, redacted, or no usable Bungie content-path icon.
   */
  async ensureVendorIcon(): Promise<void> {
    if (!this.enabled() || this.iconLookupComplete) return;
    try {
      await this.manifest.ensureVendorDefs();
      const url = this.manifest.getVendorIconUrl(TYRA_VENDOR_HASH);
      this.iconUrl.set(url);
      this.iconLookupComplete = true;
    } catch {
      this.iconUrl.set(null);
      if (this.iconLookupFailedOnce) {
        this.iconLookupComplete = true;
      } else {
        this.iconLookupFailedOnce = true;
      }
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
