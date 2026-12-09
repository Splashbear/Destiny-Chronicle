import { Injectable, inject, signal } from '@angular/core';
import { DestinyManifestService } from './destiny-manifest.service';
import {
  selectTellMeSomething,
  selectTyraInlineLine,
  selectTyraPanelNotes,
  selectTyraPanelStoryFromList,
  selectYearInReviewForPanel,
  TyraDossierNotesContext,
  TyraNoteLine,
} from '../utils/tyra-dossier-notes';
import type { TyraInsightTap } from '../utils/tyra-insights';
import { collectTyraStories, type TyraStoryLine } from '../utils/tyra-stories';
import type { TyraYearInReviewTeaser } from '../utils/tyra-year-review';
import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import { rememberTyraSeenFactIds } from '../utils/tyra-seen-facts';


const STORAGE_KEY = 'dc-tyra-narrator';
/** DestinyVendorDefinition — Farm Cryptarch (Tyra Karn). */
export const TYRA_VENDOR_HASH = 1748437699;

/**
 * Tyra Karn narrator: enabled toggle, notes panel, optional official vendor icon.
 * Default on. Persisted like Text view (`dc-text-view`), key `dc-tyra-narrator`.
 * Icon comes only from the cached DestinyManifestService vendor table — no Platform entity call.
 * No AI. No who-viewed logging.
 */
@Injectable({ providedIn: 'root' })
export class TyraNarratorService {
  /** Signal so OnPush screens redraw when the header toggle changes. */
  readonly enabled = signal(true);
  /** Notes panel open (header button); independent of `enabled`. */
  readonly panelOpen = signal(false);
  /** True when a dossier has selected accounts (gate may still be up). */
  readonly dossierActive = signal(false);
  /**
   * Resolved Bungie CDN URL for Tyra’s vendor icon, or null when unavailable.
   * Never set from wiki / fan art.
   */
  readonly iconUrl = signal<string | null>(null);
  /** Latest dossier snapshot for note selection (no identifiers for analytics). */
  readonly notesContext = signal<TyraDossierNotesContext | null>(null);
  /** Which qualifying longer story the panel is showing. */
  readonly storyIndex = signal(0);
  /** Short insight picked by Tell me something (shown until the next pick/context). */
  readonly tellMeLine = signal<TyraNoteLine | null>(null);
  /** Stories computed once per notes context — never inside a template getter. */
  readonly resolvedStories = signal<TyraStoryLine[]>([]);

  private readonly manifest = inject(DestinyManifestService);
  /** True after a definitive lookup (icon found or confirmed missing). */
  private iconLookupComplete = false;
  /** Allow one retry when the first attempt throws (manifest not ready, etc.). */
  private iconLookupFailedOnce = false;
  /** Host registers tap-through to the proving UI. */
  private insightTapHandler: ((tap: TyraInsightTap) => void) | null = null;
  /** Story ids already shown (initial panel story counts). */
  private shownStoryIds = new Set<string>();
  /** Key of the context the resolved stories were built for. */
  private storiesContextKey = '';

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

  /** @deprecated Prefer setEnabled from the in-panel switch; kept for tests. */
  toggle(): void {
    this.setEnabled(!this.enabled());
  }

  setEnabled(on: boolean): void {
    this.enabled.set(on);
    this.persist();
    if (on) void this.ensureVendorIcon();
  }

  setDossierActive(active: boolean): void {
    this.dossierActive.set(!!active);
    if (!active) {
      this.panelOpen.set(false);
      this.notesContext.set(null);
      this.clearStoryState();
    }
  }

  publishNotesContext(ctx: TyraDossierNotesContext | null): void {
    this.notesContext.set(ctx);
    this.rebuildStoriesIfNeeded(ctx);
  }

  /** Player-search registers navigation for spoken-line taps. */
  setInsightTapHandler(handler: ((tap: TyraInsightTap) => void) | null): void {
    this.insightTapHandler = handler;
  }

  activateInsightTap(tap: TyraInsightTap | null | undefined): void {
    if (!tap || !this.insightTapHandler) return;
    this.insightTapHandler(tap);
  }

  togglePanel(): void {
    if (this.panelOpen()) {
      this.closePanel();
    } else {
      this.openPanel();
    }
  }

  openPanel(): void {
    if (!this.dossierActive()) return;
    this.panelOpen.set(true);
    if (this.enabled()) void this.ensureVendorIcon();
  }

  closePanel(): void {
    this.panelOpen.set(false);
  }

  panelNotes(): TyraNoteLine[] {
    if (!this.enabled()) {
      return [
        {
          id: 34,
          text: 'Notes are hidden. Flip the switch when you want me to speak.',
        },
      ];
    }
    return selectTyraPanelNotes(this.notesContext());
  }

  /** Longer story below the short insight line; null when hidden or silent. */
  panelStory(): TyraStoryLine | null {
    if (!this.enabled()) return null;
    return selectTyraPanelStoryFromList(this.resolvedStories(), this.storyIndex());
  }

  /** Optional short insight from the last Tell me something tap. */
  panelTellMeLine(): TyraNoteLine | null {
    if (!this.enabled()) return null;
    return this.tellMeLine();
  }

  tellMeSomethingLabel(): string {
    const def = tyraLineById(26);
    return def ? fillTyraTemplate(def.template, {}) : 'Tell me something';
  }

  /**
   * Advance unused short insights (shown in the panel), then the next unshown story.
   * Stops after the last story (no loop). Marks insights seen only after display.
   */
  tellMeSomething(): TyraNoteLine {
    if (!this.enabled()) {
      return {
        id: 34,
        text: 'Notes are hidden. Flip the switch when you want me to speak.',
      };
    }
    const result = selectTellMeSomething(this.notesContext(), {
      stories: this.resolvedStories(),
      shownStoryIds: this.shownStoryIds,
    });
    if (result.kind === 'insight') {
      this.tellMeLine.set({
        id: result.id,
        text: result.text,
        factId: result.factId,
        tap: result.tap || null,
      });
      if (result.pendingSeenFactIds?.length) {
        rememberTyraSeenFactIds(result.pendingSeenFactIds);
      }
      return result;
    }
    if (result.kind === 'story' && result.story && result.storyIndex != null) {
      this.tellMeLine.set(null);
      this.storyIndex.set(result.storyIndex);
      this.shownStoryIds.add(result.story.storyId);
      return result;
    }
    this.tellMeLine.set(null);
    return result;
  }

  /** Short Year in Review teaser for the notes panel (opens the dossier page). */
  yearInReviewTeaser(): TyraYearInReviewTeaser | null {
    if (!this.enabled()) return null;
    return selectYearInReviewForPanel(this.notesContext());
  }

  /** @deprecated use yearInReviewTeaser */
  yearInReview(): TyraYearInReviewTeaser | null {
    return this.yearInReviewTeaser();
  }

  inlineLine(): TyraNoteLine | null {
    if (!this.enabled()) return null;
    return selectTyraInlineLine(this.notesContext());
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

  private rebuildStoriesIfNeeded(ctx: TyraDossierNotesContext | null): void {
    if (!ctx || ctx.statsPending) {
      this.clearStoryState();
      return;
    }
    const key = storyContextKey(ctx);
    if (key === this.storiesContextKey && this.resolvedStories().length) {
      return;
    }
    const stories = collectTyraStories(ctx.stories || null);
    this.storiesContextKey = key;
    this.resolvedStories.set(stories);
    this.storyIndex.set(0);
    this.tellMeLine.set(null);
    this.shownStoryIds = new Set(stories[0] ? [stories[0].storyId] : []);
  }

  private clearStoryState(): void {
    this.resolvedStories.set([]);
    this.storyIndex.set(0);
    this.tellMeLine.set(null);
    this.shownStoryIds = new Set();
    this.storiesContextKey = '';
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, this.enabled() ? '1' : '0');
    } catch {
      /* private browsing */
    }
  }
}

function storyContextKey(ctx: TyraDossierNotesContext): string {
  const s = ctx.stories;
  const actN = s?.activities?.length || 0;
  const rostN = s?.d2Rosters?.length || 0;
  const partN = s?.partners?.length || 0;
  return [
    ctx.accountKey,
    ctx.dateKey,
    s?.timeZone || '',
    s?.asOfYear ?? '',
    s?.pending ? '1' : '0',
    actN,
    rostN,
    partN,
  ].join('|');
}
