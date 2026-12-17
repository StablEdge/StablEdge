/**
 * 「我拒绝的」（待办历史 F4，界面稿 1 ④、4 ④⑤⑥）的常量：列表行、只读卡弹窗的文案键、样式与测试标记。
 * 数据见 `declinedOffers.ts`。
 */
import type { ToneTagTone } from "../../../shared/ui/ToneTag";

/** 行 id 前缀：和任务 id、派出记录分开，列表 key 不撞。 */
export const DECLINED_ROW_ID_PREFIX = "declined:";

/** 结局标签的色调：只读记录，不提醒。 */
export const DECLINED_TAG_TONE: ToneTagTone = "neutral";

const P = "issues.declined";
export const DECLINED_OFFER_KEY = {
  tag: `${P}.tag`,
  /** 「张三 派来，我已拒绝」，有原因时「……：原因」。 */
  line: `${P}.line`,
  lineReason: `${P}.lineReason`,
  readOnly: `${P}.readOnly`,
  note: `${P}.note`,
  assigned: `${P}.assigned`,
  reasonTitle: `${P}.reasonTitle`,
  noReason: `${P}.noReason`,
  suggest: `${P}.suggest`,
  gone: `${P}.gone`,
  viewInMessages: `${P}.viewInMessages`,
  askAgain: `${P}.askAgain`,
  askAgainHint: `${P}.askAgainHint`,
  /** 「再要一次」预填进对话输入框的草稿（不自动发）。 */
  draft: `${P}.draft`,
  loading: "issues.detail.loading",
  loadFailed: "issues.quick.loadFailed",
  retry: "issues.quick.retry",
} as const;

/** 列表里的状态列：实心的中性色圆点（只读记录，没有本机任务）。 */
export const DECLINED_ROW_DOT_CLASS = "h-2.5 w-2.5 rounded-full bg-fg-subtle";

/** 只读卡弹窗正文。 */
export const DECLINED_BODY_CLASS = "flex flex-col gap-3 p-4";
export const DECLINED_NOTE_CLASS =
  "flex items-center gap-2 rounded-md bg-surface-hover px-3 py-2 text-caption text-fg-muted";
export const DECLINED_ASSIGNER_CLASS = "flex items-center gap-1.5 text-caption text-fg-muted";
export const DECLINED_ASSIGNER_NAME_CLASS = "font-medium text-fg";
export const DECLINED_CONTENT_CLASS =
  "whitespace-pre-wrap break-words rounded-md bg-surface-hover px-3 py-2.5 text-body text-fg";
export const DECLINED_LABEL_CLASS = "text-micro text-fg-subtle";
export const DECLINED_REASON_CLASS =
  "whitespace-pre-wrap break-words rounded-md bg-surface-hover px-3 py-2 text-caption text-fg-secondary";
export const DECLINED_ACTIONS_CLASS = "flex items-center gap-2";
export const DECLINED_NOTE_ICON_SIZE = 14;

export const DECLINED_OFFER_TEST_ID = {
  row: "issue-declined-row",
  modal: "issue-declined-card",
  content: "issue-declined-content",
  gone: "issue-declined-gone",
  error: "issue-declined-error",
  suggest: "issue-declined-suggest",
  view: "issue-declined-view",
  askAgain: "issue-declined-ask-again",
} as const;
