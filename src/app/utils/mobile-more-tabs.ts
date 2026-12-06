/** Tabs that live under the mobile bottom-bar More menu (not primary tab buttons). */
export const MOBILE_MORE_TABS = [
  'accomplishments',
  'heatmap',
  'playedWith',
  'yearInReview',
] as const;

export type MobileMoreTab = (typeof MOBILE_MORE_TABS)[number];

export function isMobileMoreTab(tab: string | null | undefined): boolean {
  return !!tab && (MOBILE_MORE_TABS as readonly string[]).includes(tab);
}

/** More button aria-selected: menu open, or a More-menu tab is active. */
export function mobileMoreAriaSelected(
  mobileMoreOpen: boolean,
  activeTab: string | null | undefined
): boolean {
  return !!mobileMoreOpen || isMobileMoreTab(activeTab);
}
