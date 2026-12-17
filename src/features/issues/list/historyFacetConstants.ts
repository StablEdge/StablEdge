/**
 * 待办历史的几个筛选维度（F1，界面稿 1、2）：「已结束」页签按结论 / 方向 / 对方筛，「总览」按截止快筛
 *（用户 11-22 定：过期不算结束，只在总览加「已逾期 / 今天到期」）。
 */
import type { Outcome } from "../../../generated/commands";
import { ISSUE_LIST_I18N_PREFIX } from "./constants";

/** 结论：宿主五种结局并成三类（列表顶上的 chips 与筛选弹层同一份）。 */
export const OUTCOME_FILTER_KEYS = ["completed", "cancelled", "dropped"] as const;
export type OutcomeFilterKey = (typeof OUTCOME_FILTER_KEYS)[number];

/** 合并算「已完成」，关闭算「不做了 / 关闭」；没有结局的老数据也算后一类（见 `outcomeKeyOf`）。 */
export const OUTCOME_FILTER_OF: Readonly<Record<Outcome, OutcomeFilterKey>> = {
  completed: "completed",
  merged: "completed",
  cancelled: "cancelled",
  dropped: "dropped",
  closed: "dropped",
};
export const OUTCOME_FILTER_FALLBACK: OutcomeFilterKey = "dropped";

/**
 * 竖线右边的记录类（界面稿 1 ③④）：不是本机任务的结局，是派出 / 派任务的记录，和结论共用一个单选。
 * 「派出未成」见 `colleague/dispatchRecordConstants`，「我拒绝的」见 `colleague/declinedOfferConstants`。
 * 取值和记录行的 `kind` 一致（`dispatchRecordRows.RecordRow`）。
 */
export const RECORD_FILTER_KEYS = ["dispatch", "declined"] as const;
export type RecordFilterKey = (typeof RECORD_FILTER_KEYS)[number];

/** 方向：我派出的 / 派给我的；不涉及同事的任务只在「全部」里。 */
export const DIRECTION_FILTER_KEYS = ["sent", "received"] as const;
export type DirectionFilterKey = (typeof DIRECTION_FILTER_KEYS)[number];

/** 总览的截止快筛。 */
export const DUE_FILTER_KEYS = ["overdue", "dueToday"] as const;
export type DueFilterKey = (typeof DUE_FILTER_KEYS)[number];

/** 对方名字没取到时的分组键（显示「同事（名字未知）」）。 */
export const UNKNOWN_PEER = "";

const P = `${ISSUE_LIST_I18N_PREFIX}.facet`;

export const HISTORY_FACET_KEY = {
  outcomeTitle: `${P}.outcome.title`,
  outcome: (key: OutcomeFilterKey) => `${P}.outcome.${key}`,
  recordTitle: `${P}.record.title`,
  record: (key: RecordFilterKey) => `${P}.record.${key}`,
  directionTitle: `${P}.direction.title`,
  direction: (key: DirectionFilterKey) => `${P}.direction.${key}`,
  peerTitle: `${P}.peer.title`,
  peerSearch: `${P}.peer.search`,
  peerUnknown: `${P}.peer.unknown`,
  peerEmpty: `${P}.peer.empty`,
  due: (key: DueFilterKey) => `${P}.due.${key}`,
  chipsLabel: `${P}.chips`,
} as const;

/** 列表顶上的 chips 行：与列表同宽，在列表上方。 */
export const HISTORY_CHIPS_BAR_CLASS = "flex flex-wrap items-center gap-1 px-4 pt-3";
export const HISTORY_CHIP_COUNT_CLASS = "ml-1 tabular-nums opacity-70";
/** 对方列表：搜索框 + 可滚动的名单。 */
export const PEER_LIST_CLASS = "max-h-48 overflow-y-auto";
export const PEER_ROW_CLASS =
  "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-caption text-fg-secondary hover:bg-surface-hover";
export const PEER_ROW_ACTIVE_CLASS = "bg-surface-active text-fg";
export const PEER_SEARCH_CLASS =
  "mb-1 h-7 w-full rounded-md bg-surface-hover px-2 text-caption text-fg placeholder:text-fg-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const PEER_COUNT_CLASS = "ml-auto tabular-nums text-fg-subtle";
export const PEER_EMPTY_CLASS = "px-2 py-1 text-caption text-fg-subtle";

export const HISTORY_FACET_TEST_ID = {
  chips: "history-chips",
  peerList: "history-peer-list",
} as const;
