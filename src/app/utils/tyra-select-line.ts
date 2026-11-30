import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';

export type TyraLoadingPhase =
  | 'searching'
  | 'decrypting'
  | 'found'
  | 'assembling'
  | 'opening'
  | 'idle-sealed'
  | 'idle-search';

export interface TyraLoadingSnapshot {
  /** Dossier title without bungie code, or Guardian. */
  name: string;
  lit: number;
  total: number;
  guardianCount: number;
  /** All account statuses are complete or error. */
  allTerminal: boolean;
  /** Dossier ready / unzipping — handoff moment. */
  opening: boolean;
  /** Idle gate state when not loading. */
  idle?: 'sealed' | 'search';
}

export interface TyraSelectedLine {
  id: number;
  text: string;
}

/**
 * Pick a Tyra loading / idle caption from the line library.
 * Returns null when the snapshot cannot support a line (caller keeps generic copy).
 */
export function selectTyraLoadingLine(snap: TyraLoadingSnapshot): TyraSelectedLine | null {
  const name = (snap.name || '').trim() || 'Guardian';
  const lit = Math.max(0, Number(snap.lit) || 0);
  const total = Math.max(0, Number(snap.total) || 0);
  const guardianCount = Math.max(0, Number(snap.guardianCount) || 0);

  if (snap.idle === 'search') {
    return filled(30, {});
  }
  if (snap.idle === 'sealed') {
    // No dedicated sealed-idle line in the library — keep generic captions.
    return null;
  }

  if (snap.opening) {
    return filled(11, {});
  }
  if (snap.allTerminal) {
    return filled(10, {});
  }
  if (total > 0 && lit >= total) {
    return filled(9, { guardianCount: guardianCount || total });
  }
  if (total > 0 && lit > 0) {
    return filled(8, { lit, total });
  }
  return filled(7, { name });
}

/** Optional subline when four guardians are on the dossier. */
export function selectTyraLoadingSubline(snap: TyraLoadingSnapshot): TyraSelectedLine | null {
  if (snap.idle) return null;
  const name = (snap.name || '').trim() || 'Guardian';
  const n = Math.max(0, Number(snap.guardianCount) || 0);
  if (n === 4) return filled(29, { name });
  return null;
}

function filled(id: number, vars: Record<string, string | number | undefined | null>): TyraSelectedLine | null {
  const def = tyraLineById(id);
  if (!def) return null;
  const text = fillTyraTemplate(def.template, vars);
  if (/\{[a-zA-Z0-9_]+\}/.test(text)) return null; // incomplete fill → say nothing
  return { id, text };
}
