/** 插件卡（方案 §4.2、§4.5）的文案键、提示与样式。卡片外壳、菜单沿用 constants.ts。 */
import type { PluginStarterAction } from "../../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";

export const PLUGIN_CARD_SEND_KEY = "empty.plugin.send";
export const PLUGIN_CARD_INVOKE_KEY = "empty.plugin.invoke";
export const PLUGIN_CARD_HIDE_PLUGIN_KEY = "empty.plugin.hidePlugin";
export const PLUGIN_CARD_FAILED_TITLE_KEY = "empty.plugin.failedTitle";
export const PLUGIN_CARD_FAILED_BODY_KEY = "empty.plugin.failedBody";
export const PLUGIN_CARD_SEND_FAILED_TITLE_KEY = "empty.plugin.sendFailedTitle";
export const PLUGIN_CARD_NOT_GRANTED_BODY_KEY = "empty.plugin.notGrantedBody";
export const PLUGIN_CARD_GONE_BODY_KEY = "empty.plugin.goneBody";
export const PLUGIN_CARD_INSERT_KEY = "empty.plugin.insert";
export const PLUGIN_CARD_INSERT_FAILED_TITLE_KEY = "empty.plugin.insertFailedTitle";

const ERR = PLUGIN_WORKSPACE_ERROR;

/** insert 卡（插件对话包裹）：宿主错误码 → 提示正文；不在表里的用通用正文。 */
export const PLUGIN_CARD_CHIP_BODY_KEY: Readonly<Record<string, string>> = {
  [ERR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED]: "empty.plugin.chipDisabledBody",
  [ERR.PLUGIN_CHAT_CHIP_NOT_DECLARED]: "empty.plugin.chipNotDeclaredBody",
  [ERR.PLUGIN_CHAT_CHIP_RESOURCE_INVALID]: "empty.plugin.chipResourceInvalidBody",
  [ERR.PLUGIN_CHAT_CHIP_TOO_LARGE]: "empty.plugin.chipTooLargeBody",
  [ERR.PLUGIN_CHAT_CHIP_NO_COMPOSER]: "empty.plugin.chipNoComposerBody",
};

/** 这几种失败说明卡已过时（插件停了、包裹没了）：立即重拉列表。 */
export const PLUGIN_CARD_CHIP_STALE_CODES: ReadonlySet<string> = new Set<string>([
  ERR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED,
  ERR.PLUGIN_CHAT_CHIP_NOT_DECLARED,
]);

/** 引入卡的 action 值（生成的 `PluginStarterAction` 里的 `insert`）。 */
export const PLUGIN_STARTER_INSERT_ACTION: Extract<PluginStarterAction, "insert"> = "insert";

/** 宿主 `plugin_starter_card_invoke` 的错误码（docs/error-codes.md）。 */
export const PLUGIN_STARTER_ERROR = {
  /** 插件没装 / 停用、卡已不在当前列表：重拉列表。 */
  CARD_NOT_FOUND: "PLUGIN_STARTER_CARD_NOT_FOUND",
  /** send 卡的 agent.trigger 授权已被收回：不发、不退成填入，提示后重拉列表。 */
  SEND_NOT_GRANTED: "PLUGIN_STARTER_SEND_NOT_GRANTED",
} as const;

/** 点卡失败的提示：同一插件再失败时覆盖上一条。 */
export const PLUGIN_CARD_NOTICE_ID_PREFIX = "example-plugin-card:";
export const PLUGIN_CARD_NOTICE_MS = 8000;
export const PLUGIN_CARD_LOG_TAG = "[example-cards]";
/**
 * 插件装好、启停、升级、授权变化后，当场重拉一次列表，过这么久（ms）再补拉一次：
 * 宿主拉插件动态卡的超时是 1.5 s，补拉时刚冷启动的 Worker 给的卡就在缓存里了。
 */
export const PLUGIN_CARD_LIFECYCLE_REFETCH_MS = 2500;

/** 底部胶囊里的插件图标（px），和稿子一致。 */
export const PLUGIN_CARD_PILL_ICON_PX = 16;
/** 动作圆钮里的箭头（px）。 */
export const PLUGIN_CARD_ACTION_ICON_SIZE = 12;

/**
 * 带背景的卡：背景裁在一层自己的圆角盒子里（外壳不裁，不然按钮的焦点环被切掉），
 * 背景层、遮罩、胶囊的样式都在 exampleCards.css 里。
 */
export const PLUGIN_CARD_BG_SHELL_CLASS = "sd-plugin-card";
export const PLUGIN_CARD_BG_CLIP_CLASS = "sd-plugin-card-bg";
export const PLUGIN_CARD_BG_LAYER_CLASS = "sd-plugin-card-layer";
export const PLUGIN_CARD_SCRIM_CLASS = "sd-plugin-card-scrim";
/** 有背景时标题从 fg-muted 提到 fg。 */
export const PLUGIN_CARD_BG_TEXT_CLASS = "line-clamp-2 pr-6 text-body leading-snug text-fg";
export const PLUGIN_CARD_FOOTER_CLASS = "flex min-w-0 items-center gap-1.5";
/** 胶囊高度（与动作圆钮同为 --sd-plugin-pill-size）写在 exampleCards.css。 */
export const PLUGIN_CARD_PILL_CLASS =
  "sd-plugin-card-pill sd-plugin-card-name-pill inline-flex min-w-0 items-center gap-1 rounded-full pl-0.5 pr-2 text-micro text-fg-secondary";
export const PLUGIN_CARD_NAME_CLASS = "min-w-0 truncate text-micro text-fg-subtle";
export const PLUGIN_CARD_NAME_IN_PILL_CLASS = "min-w-0 truncate";
export const PLUGIN_CARD_KIND_CLASS =
  "ml-auto inline-flex shrink-0 items-center gap-0.5 text-micro text-fg-subtle";
export const PLUGIN_CARD_ACTION_PILL_CLASS =
  "sd-plugin-card-pill sd-plugin-card-action ml-auto inline-flex shrink-0 items-center justify-center rounded-full text-fg-secondary";

/** 卡上的「查看」按钮（0.4.6 示例卡查看浮层）：插件没给 label 时用的宿主文案、testId。 */
export const PLUGIN_CARD_VIEW_KEY = "empty.plugin.view";
export const PLUGIN_CARD_VIEW_TEST_ID = "plugin-example-card-view";

/** 背景 `position` → CSS background-position。 */
export const PLUGIN_CARD_BG_POSITION: Record<string, string> = {
  center: "center",
  top: "center top",
  bottom: "center bottom",
  left: "left center",
  right: "right center",
};
