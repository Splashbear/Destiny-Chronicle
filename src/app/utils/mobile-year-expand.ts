/** Keep user-expanded year keys in sync before collapse state is persisted. */

/**
 * Update the expanded-years set for a year toggle *before* persist.
 * Expanding (wasCollapsed) adds the key; collapsing removes it.
 */
export function applyUserYearExpandPreference(input: {
  key: string;
  wasCollapsed: boolean;
  userExpanded: Set<string> | null | undefined;
}): Set<string> {
  const next = new Set(input.userExpanded || []);
  if (input.wasCollapsed) next.add(input.key);
  else next.delete(input.key);
  return next;
}
