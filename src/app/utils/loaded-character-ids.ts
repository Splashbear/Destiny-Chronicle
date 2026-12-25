/**
 * One rule for "characters not loaded yet".
 * An empty or missing character list is not a count of zero and is not
 * permission to count every stored character, including deleted ones.
 */
import { getCharacterId } from './character-profile';

/** Current character ids, or null when the account character list is not loaded. */
export function loadedCharacterIds(
  characters: readonly unknown[] | null | undefined
): string[] | null {
  if (!Array.isArray(characters) || characters.length === 0) return null;
  const ids = characters
    .map((ch) => getCharacterId(ch))
    .filter((id): id is string => !!id);
  return ids.length ? ids : null;
}

export interface CharacterListProbeAccount {
  key: string;
  characters: readonly unknown[] | null | undefined;
}

/**
 * Wait until every account has a loaded character list.
 * Throws with the pending account keys if the timeout elapses.
 */
export async function awaitLoadedCharacterLists(
  read: () => CharacterListProbeAccount[],
  opts: {
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {}
): Promise<Record<string, string[]>> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? (() => Date.now());
  const start = now();
  let pending: string[] = [];
  while (now() - start < timeoutMs) {
    const loaded: Record<string, string[]> = {};
    pending = [];
    for (const account of read()) {
      const ids = loadedCharacterIds(account.characters);
      if (!ids) pending.push(account.key);
      else loaded[account.key] = ids;
    }
    if (pending.length === 0) return loaded;
    await sleep(250);
  }
  throw new Error(
    `[accuracy] character list not loaded: ${pending.join(', ') || '(unknown)'}`
  );
}
