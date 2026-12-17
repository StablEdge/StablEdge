/**
 * 问题表（P3a）前端常量：上限、状态、错误码映射与复用的 class。
 * 上限与宿主契约同值；视觉 class 一律从产物抽屉 / 对话雾块现有常量派生。
 */
import type { StatusTagTone } from "../../../../shared/ui/statusDot";
import type { ThreadQuestionStatus } from "../../../../platform/threadQuestionCommands";
import { ARTIFACT_PANEL_BODY_CLASS } from "../../../agent-outputs/drawerConstants";
import {
  CHAT_BLOCK_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_CODE_TAG_CLASS,
} from "../../surface/chatSurfaceStyles";

/** 与宿主上限同值。 */
export const QUESTION_BODY_MAX_CHARS = 4000;
export const QUESTION_OPTIONS_MAX = 8;
export const QUESTION_EXCERPT_MAX_CHARS = 280;
export const QUESTION_PENDING_MAX = 50;
/** 宿主侧最多尝试回传的次数；达到后标为回传失败，等用户重试。 */
export const QUESTION_DELIVERY_MAX_ATTEMPTS = 3;

/**
 * 表里回答 agent_card 记录后，宿主暂停认领这么久，留给前端把答案交给还在等的提问卡。
 * 必须与宿主 `QUESTION_CARD_HANDOFF_MS` 同值；超过它前端就不再交给卡片，由宿主自己回传。
 */
export const QUESTION_CARD_HANDOFF_MS = 15_000;

/** 展示序号前缀：Q-1、Q-2…；`QuestionAnswerRef.no` 同样用它拼。 */
export const QUESTION_NO_PREFIX = "Q-";
/** 回答正文：每条「Q-n：回答」，多条之间空一行；选项与补充说明之间的分隔。 */
export const QUESTION_ANSWER_LINE_SEPARATOR = "：";
export const QUESTION_ANSWER_BLOCK_SEPARATOR = "\n\n";
export const QUESTION_ANSWER_OPTION_SEPARATOR = "\n";
/** `QuestionAnswerRef.text` 里标题与正文的分隔。 */
export const QUESTION_REF_TEXT_SEPARATOR = "\n";

export const QUESTION_STATUS = {
  PENDING: "pending",
  ANSWERED: "answered",
  DELIVERED: "delivered",
  VOID: "void",
} as const satisfies Record<string, ThreadQuestionStatus>;

/** 列表筛选：四种状态之外再加「回传失败」与「全部」，默认待答。 */
export const QUESTION_FILTER = {
  PENDING: "pending",
  ANSWERED: "answered",
  DELIVERED: "delivered",
  VOID: "void",
  FAILED: "failed",
  ALL: "all",
} as const;
export type QuestionFilter = (typeof QUESTION_FILTER)[keyof typeof QUESTION_FILTER];
export const QUESTION_FILTERS: readonly QuestionFilter[] = Object.values(QUESTION_FILTER);
export const QUESTION_DEFAULT_FILTER: QuestionFilter = QUESTION_FILTER.PENDING;

/** 卡片上显示的状态（回传失败单列一档）。 */
export type QuestionDisplayState = ThreadQuestionStatus | typeof QUESTION_FILTER.FAILED;
export const QUESTION_STATE_TONE: Readonly<Record<QuestionDisplayState, StatusTagTone>> = {
  pending: "wait",
  answered: "run",
  delivered: "ok",
  void: "off",
  failed: "bad",
};

/** 宿主错误码（与 Rust codes.rs 对齐）。只有 STORE_FAILED 可重试。 */
export const QUESTION_ERROR = {
  NOT_FOUND: "QUESTION_NOT_FOUND",
  NOT_PERMITTED: "QUESTION_NOT_PERMITTED",
  STATE_CONFLICT: "QUESTION_STATE_CONFLICT",
  BODY_INVALID: "QUESTION_BODY_INVALID",
  PENDING_LIMIT: "QUESTION_PENDING_LIMIT",
  STORE_FAILED: "QUESTION_STORE_FAILED",
} as const;
export const QUESTION_ERROR_I18N: Readonly<Record<string, string>> = {
  [QUESTION_ERROR.NOT_FOUND]: "masterSlave.question.error.notFound",
  [QUESTION_ERROR.NOT_PERMITTED]: "masterSlave.question.error.notPermitted",
  [QUESTION_ERROR.STATE_CONFLICT]: "masterSlave.question.error.stateConflict",
  [QUESTION_ERROR.BODY_INVALID]: "masterSlave.question.error.bodyInvalid",
  [QUESTION_ERROR.PENDING_LIMIT]: "masterSlave.question.error.pendingLimit",
  [QUESTION_ERROR.STORE_FAILED]: "masterSlave.question.error.storeFailed",
};
export const QUESTION_ERROR_I18N_GENERIC = "masterSlave.question.error.generic";
export const QUESTION_ERROR_I18N_PARAMS = { max: QUESTION_PENDING_MAX } as const;

/** 回传结算时写给宿主的失败原因（真失败，attempts 加一）。软释放不带原因。 */
export const QUESTION_SETTLE_ERROR = {
  SEND_REJECTED: "send_rejected",
  SAVE_TIMEOUT: "save_timeout",
} as const;

/** 从新问题小窗点开某个问题后，对应卡片高亮的时长。 */
export const QUESTION_FOCUS_HIGHLIGHT_MS = 2400;

/** 作废原因草稿在 drafts 里的键后缀。 */
export const QUESTION_VOID_DRAFT_SUFFIX = "#void";

/* ---------- 样式（全部复用现有常量） ---------- */

/** 面板外层：顶部批量条在滚动区外，下方是可滚动的列表。 */
export const QUESTION_PANEL_CLASS = "flex min-h-0 flex-1 flex-col";
export const QUESTION_PANEL_SCROLL_CLASS = `${ARTIFACT_PANEL_BODY_CLASS} pt-2`;

/** 问题卡：对话雾块外壳，卡头与正文同一层内边距。 */
export const QUESTION_CARD_CLASS = `${CHAT_BLOCK_CLASS} mb-2 flex flex-col gap-2 px-3 pb-3 pt-2.5`;
/** 被定位的卡片：只加不占布局的焦点环，不改尺寸。 */
export const QUESTION_CARD_FOCUSED_CLASS = "ring-2 ring-focus";
/**
 * 卡头一行（改版 ⑦）：编号、来源（可截断）、轮次（不折行），右侧「已填」与状态。
 */
export const QUESTION_CARD_HEAD_CLASS = "flex min-w-0 items-center gap-2";
export const QUESTION_CARD_HEAD_SEP = "·";
export const QUESTION_CARD_HEAD_SEP_CLASS = "shrink-0 text-caption text-fg-subtle";
export const QUESTION_CARD_HEAD_TRAIL_CLASS = "ml-auto flex shrink-0 items-center gap-2";
/** 卡头「已填」小标记（改版 ⑤）：选中色小字，不加底。 */
export const QUESTION_FILLED_TAG_CLASS =
  "inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-micro font-medium text-chat-selected-fg";
export const QUESTION_FILLED_TAG_ICON_SIZE = 12;
export const QUESTION_CARD_BODY_CLASS = "space-y-2";
export const QUESTION_TITLE_CLASS = "text-body font-medium text-fg";
export const QUESTION_TEXT_CLASS = "whitespace-pre-wrap break-words text-body text-fg-secondary";
export const QUESTION_META_CLASS = "text-caption text-fg-subtle";
export const QUESTION_ANSWER_TEXT_CLASS = "whitespace-pre-wrap break-words text-body text-fg";
/** 行内代码：雾块里的等宽小标签。 */
export const QUESTION_INLINE_CODE_CLASS = CHAT_CODE_TAG_CLASS;
export const QUESTION_LINK_CLASS = "text-brand underline-offset-2 hover:underline";
/** 待答数按钮：本身不画底，只包一颗 UnreadBadge；键盘焦点时画环。 */
export const QUESTION_PENDING_BUTTON_CLASS =
  "inline-flex shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
/** 菜单行标题后的待答数：灰字、不带底。 */
export const QUESTION_PENDING_MUTED_CLASS = "shrink-0 text-micro tabular-nums text-fg-subtle";
/**
 * 筛选条：单行横向滚动（隐藏滚动条，复用标签栏的 sd-workspaceTabScroller），窄抽屉里不换行。
 * 每项是一个不折行的按钮：名称 + 不带底的小字计数（改版 ⑥）。
 */
export const QUESTION_FILTER_ROW_CLASS =
  "sd-workspaceTabScroller flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto px-2 pb-2";
export const QUESTION_FILTER_CHIP_CLASS =
  "inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-caption transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const QUESTION_FILTER_CHIP_IDLE_CLASS = "text-fg-muted hover:bg-surface-hover hover:text-fg";
/**
 * 当前项底色用消息行选中色：深色下 surface-active 与面板底同色、看不出来（改版 ⑥）。
 */
export const QUESTION_FILTER_CHIP_ACTIVE_CLASS = "bg-chat-message-row-selected text-fg";
const QUESTION_FILTER_COUNT_BASE_CLASS = "min-w-3 text-center text-micro tabular-nums";
export const QUESTION_FILTER_COUNT_CLASS = `${QUESTION_FILTER_COUNT_BASE_CLASS} text-fg-subtle`;
/** 「回传失败」有数时计数用错误色。 */
export const QUESTION_FILTER_COUNT_BAD_CLASS = `${QUESTION_FILTER_COUNT_BASE_CLASS} text-chat-status-bad`;
/** 空状态：图标在上、文字在下，居中且不靠固定最小高度，窄抽屉里不重叠。 */
export const QUESTION_EMPTY_CLASS =
  "flex flex-col items-center justify-center gap-2 px-6 py-10 text-center text-body text-fg-muted";
/** 镜像行的单行样式。 */
export const QUESTION_SLAVE_ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-caption transition-colors hover:bg-surface-hover";
export const QUESTION_OPTIONS_CLASS = "flex flex-wrap gap-1.5";
export const QUESTION_OPTION_BUTTON_CLASS = "px-2.5 py-1 text-caption text-fg-secondary";
export const QUESTION_ACTIONS_CLASS = "flex flex-wrap items-center justify-end gap-1.5";
/** 「补充说明」收起时的文字按钮：靠左，把作废 / 回答挤到右边（改版 ⑧）。 */
export const QUESTION_NOTE_TOGGLE_CLASS = "mr-auto -ml-3";
/** 禁用的「回答」：浅底灰字，不再是发白的蓝色（改版 ⑨）。 */
export const QUESTION_SUBMIT_CLASS = `${CHAT_BUTTON_PRIMARY_CLASS} disabled:bg-chat-inset disabled:text-fg-subtle disabled:opacity-100`;
/** 气泡上方「问题表回答 Q-n」小标：与子代理插话标记同款。 */
export const QUESTION_ANSWER_TAG_CLASS = "text-micro text-fg-subtle hover:text-brand";
export const QUESTION_ICON_SIZE = 14;
/**
 * 待答清零后提示条先留着原位（不可见、不可交互），直到本对话开始下一轮再收起：
 * 输入区是悬浮层，它变矮会让消息列表底部占位跟着缩、整列内容跳一下；新一轮开始时
 * 列表本来就要重新置顶，那时再收起就看不出来。
 */
export const PENDING_STRIP_RESERVED_CLASS = "invisible pointer-events-none";
