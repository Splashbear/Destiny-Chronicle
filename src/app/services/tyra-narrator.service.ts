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
import { collectTyraStoriesAsync, type TyraStoryLine } from '../utils/tyra-stories';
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
  /** True while deferred story build is in flight (panel shows a short loading line). */
  readonly storiesBuilding = signal(false);

  private readonly manifest = inject(DestinyManifestService);
  /** True after a definitive lookup (icon found or confirmed missing). */
  private iconLookupComplete = false;
  /** Allow one retry when the first attempt throws (manifest not ready, etc.). */
  private iconLookupFailedOnce = false;
  /** Host registers tap-through to the proving UI. */
  private insightTapHandler: ((tap: TyraInsightTap) => void) | null = null;
  /** Story ids already shown (initial panel story counts). */
  private shownStoryIds = new Set<string>();
  /** Key of the context the resolved stories were built for (empty list counts as cached). */
  private storiesContextKey = '';
  /** True after a successful rebuild for storiesContextKey, including empty results. */
  private storiesBuiltForKey = false;
  private storyRebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private storyRebuildGeneration = 0;
  /** Cycle index for multi-tap stories (partner names). */
  private storyTapCursor = 0;
  /** Host fills peek partners / post-archive PGCRs when the panel opens (off lookup path). */
  private panelDataHandler: (() => void) | null = null;
  /** Host cancels peek / PGCR fill when the panel closes. */
  private panelCloseHandler: (() => void) | null = null;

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
    if (on) {
      void this.ensureVendorIcon();
      if (this.panelOpen()) this.scheduleStoryRebuild();
    } else {
      this.clearStoryState();
    }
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
    // Invalidate the cache key when context changes; do not build on the lookup path.
    if (!ctx || ctx.statsPending) {
      this.clearStoryState();
      return;
    }
    const key = storyContextKey(ctx);
    if (key !== this.storiesContextKey) {
      this.storiesContextKey = '';
      this.storiesBuiltForKey = false;
    }
    if (this.panelOpen() && this.enabled()) {
      this.scheduleStoryRebuild();
    }
  }

  /** Player-search registers navigation for spoken-line taps. */
  setInsightTapHandler(handler: ((tap: TyraInsightTap) => void) | null): void {
    this.insightTapHandler = handler;
  }

  /** Player-search registers peek + post-archive PGCR fill (never during lookup). */
  setPanelDataHandler(
    onOpen: (() => void) | null,
    onClose?: (() => void) | null
  ): void {
    this.panelDataHandler = onOpen;
    this.panelCloseHandler = onClose || null;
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
    if (this.enabled()) {
      void this.ensureVendorIcon();
      try {
        this.panelDataHandler?.();
      } catch {
        /* peek / fill are best-effort */
      }
      this.scheduleStoryRebuild();
    }
  }

  closePanel(): void {
    this.panelOpen.set(false);
    // Stop remaining story-build chunks instead of letting them finish discarded.
    this.storyRebuildGeneration++;
    if (this.storyRebuildTimer != null) {
      clearTimeout(this.storyRebuildTimer);
      this.storyRebuildTimer = null;
    }
    this.storiesBuilding.set(false);
    try {
      this.panelCloseHandler?.();
    } catch {
      /* ignore */
    }
  }

  /** Activate the next story tap in order (partners cycle on repeated taps). */
  activateStoryTap(story: TyraStoryLine | null | undefined): void {
    const taps = story?.taps || [];
    if (!taps.length) return;
    const tap = taps[this.storyTapCursor % taps.length];
    this.storyTapCursor = (this.storyTapCursor + 1) % taps.length;
    this.activateInsightTap(tap);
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

  /** Longer story below the short insight line; null when hidden, building, or silent. */
  panelStory(): TyraStoryLine | null {
    if (!this.enabled() || this.storiesBuilding()) return null;
    return selectTyraPanelStoryFromList(this.resolvedStories(), this.storyIndex());
  }

  /** Short line while stories build off the main open path. */
  panelStoryLoadingText(): string | null {
    if (!this.enabled() || !this.storiesBuilding()) return null;
    return 'Looking through your history…';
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
      this.storyTapCursor = 0;
      return result;
    }
    // "Nothing new" (line 33) — show it in the panel; do not loop stories.
    this.tellMeLine.set({
      id: result.id,
      text: result.text,
      factId: result.factId,
      tap: result.tap || null,
    });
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

  /** Defer story build so panel open / lookup are never blocked by a long sync pass. */
  private scheduleStoryRebuild(): void {
    if (!this.panelOpen() || !this.enabled()) return;
    const ctx = this.notesContext();
    if (!ctx || ctx.statsPending) {
      this.clearStoryState();
      return;
    }
    const key = storyContextKey(ctx);
    if (key === this.storiesContextKey && this.storiesBuiltForKey) {
      this.storiesBuilding.set(false);
      return;
    }
    if (this.storyRebuildTimer != null) return;
    this.storiesBuilding.set(true);
    this.storyRebuildTimer = setTimeout(() => {
      this.storyRebuildTimer = null;
      void this.rebuildStoriesIfNeeded(this.notesContext());
    }, 0);
  }

  private async rebuildStoriesIfNeeded(ctx: TyraDossierNotesContext | null): Promise<void> {
    if (!ctx || ctx.statsPending) {
      this.clearStoryState();
      return;
    }
    if (!this.panelOpen() || !this.enabled()) {
      this.storiesBuilding.set(false);
      return;
    }
    const key = storyContextKey(ctx);
    // Cache empty results too — do not rebuild on every publish.
    if (key === this.storiesContextKey && this.storiesBuiltForKey) {
      this.storiesBuilding.set(false);
      return;
    }
    const gen = ++this.storyRebuildGeneration;
    this.storiesBuilding.set(true);
    try {
      const stories = await collectTyraStoriesAsync(ctx.stories || null, {
        cancelled: () => gen !== this.storyRebuildGeneration,
        yieldFn: () => idleYield(),
      });
      if (gen !== this.storyRebuildGeneration) return; // stale — stop, do not apply
      if (!this.panelOpen() || !this.enabled()) return;
      this.storiesContextKey = key;
      this.storiesBuiltForKey = true;
      this.resolvedStories.set(stories);
      this.storyIndex.set(0);
      this.tellMeLine.set(null);
      this.storyTapCursor = 0;
      this.shownStoryIds = new Set(stories[0] ? [stories[0].storyId] : []);
    } catch {
      if (gen !== this.storyRebuildGeneration) return;
      // Never leave the panel stuck loading — cache empty and move on.
      this.storiesContextKey = key;
      this.storiesBuiltForKey = true;
      this.resolvedStories.set([]);
      this.shownStoryIds = new Set();
    } finally {
      if (gen === this.storyRebuildGeneration) {
        this.storiesBuilding.set(false);
      }
    }
  }

  private clearStoryState(): void {
    this.storyRebuildGeneration++;
    if (this.storyRebuildTimer != null) {
      clearTimeout(this.storyRebuildTimer);
      this.storyRebuildTimer = null;
    }
    this.resolvedStories.set([]);
    this.storyIndex.set(0);
    this.tellMeLine.set(null);
    this.shownStoryIds = new Set();
    this.storiesContextKey = '';
    this.storiesBuiltForKey = false;
    this.storyTapCursor = 0;
    this.storiesBuilding.set(false);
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

/** Yield to the browser (idle when available) so the notes sheet can paint. */
function idleYield(): Promise<void> {
  return new Promise(resolve => {
    const ric = (globalThis as any).requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    if (typeof ric === 'function') {
      ric(() => resolve(), { timeout: 120 });
    } else {
      setTimeout(resolve, 0);
    }
  });
}
