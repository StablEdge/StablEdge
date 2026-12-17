/**
 * 已结束的任务越积越多（待办历史 F6，界面稿 1）：按结束的日子分「今天 / 最近 7 天 / 更早」三段，
 * 一次只画一批，点「再显示 50 条」接着往下加，不翻页码。
 */
import { ISSUE_LIST_I18N_PREFIX } from "./constants";

/** 一次多显示多少条。 */
export const ENDED_PAGE_SIZE = 50;

/** 「最近 N 天」：今天之前的 N 个日历日以内。 */
export const ENDED_RECENT_DAYS = 7;

export const ENDED_BANDS = ["today", "recent", "earlier"] as const;
export type EndedBandKey = (typeof ENDED_BANDS)[number];

const P = `${ISSUE_LIST_I18N_PREFIX}.ended`;

/** 文案 key：段名、「再显示 N 条」、后面那句「共 N 条，已显示 M」。 */
export const ENDED_KEY = {
  band: (key: EndedBandKey) => `${P}.band.${key}`,
  more: `${P}.more`,
  moreHint: `${P}.moreHint`,
} as const;

/** 列表底部「再显示 50 条」整条按钮（界面稿 1 ⑤），说明那段更淡。 */
export const ENDED_MORE_CLASS =
  "mx-2 mt-2 flex h-8 items-center justify-center gap-2 rounded-md bg-surface-hover text-caption text-fg-muted transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const ENDED_MORE_HINT_CLASS = "text-fg-subtle";

export const ENDED_TEST_ID = {
  band: (key: EndedBandKey) => `ended-band-${key}`,
  bandList: (key: EndedBandKey) => `ended-band-list-${key}`,
  more: "ended-more",
} as const;
