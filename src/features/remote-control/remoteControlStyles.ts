/**
 * 远端控制页的「雾」样式（UI 稿 11-06）：只用 token 语义类，层次靠底色不描边，
 * 颜色只有蓝（在跑 / 等你）、红（失败与高风险）、灰（其余，含正常）。
 * 按钮三档直接复用 `chatSurfaceStyles`，这里只放页面自己的块与小件。
 */
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../chat/surface/chatSurfaceStyles";

export { CHAT_BUTTON_GHOST_CLASS, CHAT_BUTTON_PRIMARY_CLASS, CHAT_BUTTON_SOFT_CLASS };

/** 页面上的雾块（总览条、横幅、详情里的 box）。 */
export const RC_BLOCK_CLASS = "rounded-chat-block bg-chat-block";
export const RC_BOX_CLASS = `${RC_BLOCK_CLASS} px-3.5 pb-3.5 pt-3`;
export const RC_BOX_TITLE_CLASS =
  "mb-2.5 flex items-center gap-2 text-caption font-semibold text-fg-secondary";
/** 雾块里的次按钮换成更浅一层（嵌在雾块上，不然会和底色糊在一起）。 */
export const RC_INSET_BUTTON_CLASS = CHAT_BUTTON_SOFT_CLASS;
export const RC_DANGER_BUTTON_CLASS = `${CHAT_BUTTON_SOFT_CLASS} !text-danger`;
export const RC_DANGER_SOLID_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-chat-control bg-danger px-3 py-1 text-caption font-medium text-on-danger transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40";

/**
 * 渠道卡片的外框、悬停、按钮、图标块、「添加渠道」虚线卡都直接用能力卡那一份
 * （`components/Skills/catalogCardStyles.ts`，经 `RemoteControlCardShell` 套 `SkillCatalogCard`），
 * 这里只留卡片里的信息行（unslop 稿 11-07：「·」分隔的纯文字，等宽数字，muted 色）。
 * 手机卡的图标块也用中性底的 `CATALOG_ICON_BOX_CLASS`，不再单独给主色浅底。
 */
export const RC_CARD_META_CLASS =
  "flex flex-wrap items-center gap-x-2 gap-y-1 text-caption tabular-nums text-fg-muted";
export const RC_META_SEP_CLASS = "text-fg-subtle";
/** meta 里唯一带图标的一项：「完全操作」用主文字色加盾牌。 */
export const RC_META_STRONG_CLASS = "inline-flex items-center gap-1 font-medium text-fg";
/** 安静的纯文字标签（「Beta」）：muted，不带底色。 */
export const RC_QUIET_TAG_CLASS = "whitespace-nowrap text-micro text-fg-muted";

/** 渠道图标底托：单色、浅一层；只有自家手机用主色浅底。 */
export const RC_BRAND_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-chat-block bg-chat-inset text-fg-secondary";
export const RC_BRAND_SELF_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-chat-block bg-brand-soft text-brand";

/** 「连接」筛选直接用能力页的 `PageFilterChips`，这里不再另写 chip 样式。 */

/** 分段切换（详情页签、向导里的二选一）。 */
export const RC_SEGMENT_CLASS =
  "inline-flex gap-0.5 self-start rounded-chat-panel bg-chat-block p-0.5";
export const RC_SEGMENT_ITEM_CLASS =
  "inline-flex h-6 items-center gap-1.5 rounded-chat-control px-2.5 text-caption font-medium transition-colors";
export const RC_SEGMENT_ON_CLASS = "bg-chat-inset text-fg";
export const RC_SEGMENT_IDLE_CLASS = "text-fg-muted hover:text-fg-secondary";
/** 页签角标：问题红，待办蓝。 */
export const RC_BADGE_DANGER_CLASS =
  "inline-flex h-4 min-w-4 items-center justify-center rounded-chat-tag bg-danger-soft px-1 font-mono text-micro text-danger";
export const RC_BADGE_WAIT_CLASS =
  "inline-flex h-4 min-w-4 items-center justify-center rounded-chat-tag bg-brand-soft px-1 font-mono text-micro text-brand";

/** 提示块：只有失败是红底，待处理主色浅底，其余雾块。 */
export const RC_ALERT_CLASS = "flex items-center gap-2.5 rounded-chat-block px-3 py-2.5";
export const RC_ALERT_TONE_CLASS = {
  err: "bg-danger-soft",
  warn: "bg-brand-soft",
  info: "bg-chat-block",
} as const;
export type RcAlertTone = keyof typeof RC_ALERT_TONE_CLASS;

/** 单选项（放行方式、权限档）：浅一层底，选中主色浅底，高风险选中红浅底。 */
export const RC_CHOICE_CLASS =
  "flex cursor-pointer items-start gap-2.5 rounded-chat-control px-3 py-2.5 transition-colors";
export const RC_CHOICE_IDLE_CLASS = "bg-chat-inset hover:bg-chat-hover";
export const RC_CHOICE_ON_CLASS = "bg-brand-soft";
export const RC_CHOICE_RISK_ON_CLASS = "bg-danger-soft";

/** 详情 / 列表里的一行（会话、设备）。 */
export const RC_ROW_CLASS =
  "flex items-center gap-2.5 rounded-chat-control bg-chat-inset px-2.5 py-2";

/** 输入框：浅一层底，不描边；出错时一圈红。 */
const RC_FIELD_CLASS =
  "w-full min-w-0 rounded-chat-control bg-chat-field px-2.5 text-caption text-fg outline-none transition-shadow placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-danger";
export const RC_INPUT_CLASS = `h-8 ${RC_FIELD_CLASS}`;
/** 会很长的一行（地址）：同一套底色，不定高，随内容折行长高，整串都看得见。 */
export const RC_LONG_INPUT_CLASS = `min-h-8 py-1.5 font-mono break-all ${RC_FIELD_CLASS}`;

/** kv 列表：左列标签固定宽。 */
export const RC_KV_CLASS = "grid grid-cols-[6rem_1fr] items-center gap-x-3 gap-y-2";

/** 磁贴（向导选渠道）。 */
export const RC_TILE_CLASS =
  "flex items-center gap-2.5 rounded-chat-block bg-chat-block px-3 py-2.5 text-left transition-colors hover:bg-chat-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-chat-block";

export const RC_COUNT_CLASS = "font-mono text-caption text-fg-subtle tabular-nums";
export const RC_HINT_CLASS = "text-caption text-fg-muted";
export const RC_GHOST_BUTTON_CLASS = CHAT_BUTTON_GHOST_CLASS;
export const RC_PRIMARY_BUTTON_CLASS = CHAT_BUTTON_PRIMARY_CLASS;
