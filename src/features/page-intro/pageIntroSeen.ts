import { STORAGE_KEY } from "../../platform/storage";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import type { SidebarTab } from "../../components/Layout/layoutPrefs";

/** 有开场的四个一级页。团队页的卡通开场在 `features/agent-team/TeamIntro`，不归这里管。 */
export const PAGE_INTRO_KIND = {
  REMOTE: "remote",
  ABILITY: "ability",
  AUTOMATION: "automation",
  ISSUES: "issues",
} as const;

export type PageIntroKind = (typeof PAGE_INTRO_KIND)[keyof typeof PAGE_INTRO_KIND];

const SEEN_KEY: Record<PageIntroKind, string> = {
  [PAGE_INTRO_KIND.REMOTE]: STORAGE_KEY.SE_REMOTE_INTRO_SEEN_V1,
  [PAGE_INTRO_KIND.ABILITY]: STORAGE_KEY.SE_ABILITY_INTRO_SEEN_V1,
  [PAGE_INTRO_KIND.AUTOMATION]: STORAGE_KEY.SE_AUTOMATION_INTRO_SEEN_V1,
  [PAGE_INTRO_KIND.ISSUES]: STORAGE_KEY.SE_ISSUES_INTRO_SEEN_V1,
};

const KIND_BY_TAB: Partial<Record<SidebarTab, PageIntroKind>> = {
  "remote-control": PAGE_INTRO_KIND.REMOTE,
  skills: PAGE_INTRO_KIND.ABILITY,
  task: PAGE_INTRO_KIND.AUTOMATION,
  issues: PAGE_INTRO_KIND.ISSUES,
};

/** 一级页对应哪段开场；没有开场的页（含团队页）返回 null。 */
export function introKindForTab(tab: SidebarTab): PageIntroKind | null {
  return KIND_BY_TAB[tab] ?? null;
}

/**
 * 「看过开场」按账号、按页面记，做法与团队页（`teamIntroLayout`）相同：同一台机器换个账号登录，
 * 第一次进这几页也要放开场。老用户升级上来没有这几个键，也会各放一次。
 */
export function hasSeenPageIntro(kind: PageIntroKind): boolean {
  try {
    return scopedLocalStorage.getItem(SEEN_KEY[kind]) === "1";
  } catch {
    return true;
  }
}

export function markPageIntroSeen(kind: PageIntroKind): void {
  try {
    scopedLocalStorage.setItem(SEEN_KEY[kind], "1");
  } catch {
    // 存不下就下次再看一遍开场，不影响使用。
  }
}
