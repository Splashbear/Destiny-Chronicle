import { ActivityFirstCompletion } from '../models/guardian-firsts.model';
import { dedupeFirstCompletionsEarliest } from './guardian-firsts-dedupe';

/** Minimal IDB surface used to collect per-player Firsts. */
export interface GuardianFirstsDb {
  getFirstCompletions(
    membershipId: string,
    characterId: string,
    game: 'D1' | 'D2'
  ): Promise<{
    firstCompletions: ActivityFirstCompletion[];
    incomplete?: boolean;
    unverifiedCount?: number;
  }>;
  getStoryMilestoneFirstCompletionsForMembership(
    membershipId: string,
    game: 'D1' | 'D2'
  ): Promise<ActivityFirstCompletion[]>;
}

export interface CollectPlayerFirstsOptions {
  membershipId: string;
  characterIds: string[];
  game: 'D1' | 'D2';
  /** loadGuardianFirsts merges membership-level D1 story milestones; stats path does not. */
  includeD1MembershipStoryFirsts?: boolean;
  /** Stats path only keeps completed rows when deduping. */
  requireCompleted?: boolean;
  trace?: boolean;
}

export interface CollectPlayerFirstsResult {
  firstCompletions: ActivityFirstCompletion[];
  incomplete: boolean;
  unverifiedCount: number;
}

/**
 * Per-character getFirstCompletions (+ optional D1 membership story merge), then earliest dedupe.
 * Preserves whether any character fetch was incomplete/unverified due to PGCR throttling/failure.
 */
export async function collectPlayerFirstCompletionsDetailed(
  db: GuardianFirstsDb,
  opts: CollectPlayerFirstsOptions
): Promise<CollectPlayerFirstsResult> {
  const allFirsts: ActivityFirstCompletion[] = [];
  let incomplete = false;
  let unverifiedCount = 0;

  for (const characterId of opts.characterIds) {
    const firsts = await db.getFirstCompletions(opts.membershipId, characterId, opts.game);
    if (firsts.incomplete) incomplete = true;
    if (firsts.unverifiedCount) unverifiedCount += firsts.unverifiedCount;
    if (opts.trace) {
      const story = firsts.firstCompletions.filter(x => x.type === 'story');
      console.log('[Firsts·trace]', 'ui:after_character_getFirstCompletions', {
        characterIdTail: characterId.slice(-8),
        totalRows: firsts.firstCompletions.length,
        storyCount: story.length,
        storyReleases: story.map(s => s.storyReleaseId),
        incomplete: !!firsts.incomplete,
        unverifiedCount: firsts.unverifiedCount ?? 0,
      });
    }
    allFirsts.push(...firsts.firstCompletions);
  }

  if (opts.includeD1MembershipStoryFirsts && opts.game === 'D1' && opts.membershipId) {
    const membershipStoryFirsts = await db.getStoryMilestoneFirstCompletionsForMembership(
      opts.membershipId,
      'D1'
    );
    if (opts.trace) {
      console.log('[Firsts·trace]', 'ui:membership_story_firsts_merge', {
        membershipIdTail: opts.membershipId.slice(-8),
        storyCount: membershipStoryFirsts.length,
        storyReleases: membershipStoryFirsts.map(s => s.storyReleaseId),
      });
    }
    allFirsts.push(...membershipStoryFirsts);
  }

  const deduped = dedupeFirstCompletionsEarliest(allFirsts, {
    requireCompleted: opts.requireCompleted,
  });
  return { firstCompletions: deduped, incomplete, unverifiedCount };
}

/**
 * Choose which Firsts list to store on refresh: when `incomplete` is true
 * (PGCR throttling/failure), never replace an existing verified list with an
 * empty, smaller, or unverified one.
 */
export function selectGuardianFirstsForRefresh(
  previous: ActivityFirstCompletion[] | undefined,
  next: ActivityFirstCompletion[],
  incomplete: boolean
): { firsts: ActivityFirstCompletion[]; preserved: boolean; incomplete: boolean } {
  if (incomplete && previous && previous.length > 0) {
    const prevVerified = previous.every(f => !f.pgcrUnverified);
    const nextDegraded =
      next.length === 0 || next.length < previous.length || next.some(f => !!f.pgcrUnverified);
    if (prevVerified && nextDegraded) {
      return { firsts: previous, preserved: true, incomplete: true };
    }
  }
  return { firsts: next, preserved: false, incomplete };
}

/**
 * Per-character getFirstCompletions (+ optional D1 membership story merge), then earliest dedupe.
 * Shared by loadGuardianFirsts and calculateAccountStats (CODE_CLEANUP_SPEC).
 */
export async function collectPlayerFirstCompletions(
  db: GuardianFirstsDb,
  opts: CollectPlayerFirstsOptions
): Promise<ActivityFirstCompletion[]> {
  const res = await collectPlayerFirstCompletionsDetailed(db, opts);
  return res.firstCompletions;
}
