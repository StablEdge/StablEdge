/**
 * 插件对话包裹（0.4.6，`contributions.chat_chips[]`）前端常量：长度上限、marker / chip 属性、
 * metadata 键、类名与 i18n 键。命令名用 `CMD.PLUGIN_CHAT_CHIP_*`，错误码用生成的
 * `PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_*`，这里不再手写字面量。
 *
 * 长度上限与宿主 resolve 校验同值（草案 §1 / §4）：宿主超限拒绝不截断；正文 marker 再按这里收口。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import type { PluginChatChipOpenKind } from "../../../generated/commands";
import type { ChatChipKind } from "../chips/chatChipMarker";
import { CHIP_BASE_CLASS } from "../../../components/Chat/chatInput/chatInputClasses";

/**
 * 新对话草稿还没有 threadId 时用的值（照 `useChatAttachments` 传空串）：`composerForThread` 据此
 * 找草稿输入框，`resolvePluginChip` 原样传给宿主，附件同 `copyLocalAttachment` 落草稿目录。
 */
export const CHAT_CHIP_DRAFT_THREAD_ID = "";

/** 长度上限（字符 / 个数）。 */
export const PLUGIN_CHIP_LABEL_MAX_CHARS = 40;
export const PLUGIN_CHIP_REF_MAX_CHARS = 256;
export const PLUGIN_CHIP_TEXT_MAX_CHARS = 2000;
export const PLUGIN_CHIP_FILES_MAX = 10;
/** metadata 里记下的插件名、附件路径上限（外部数据收口，防 metadata 膨胀）。 */
export const PLUGIN_CHIP_PLUGIN_NAME_MAX_CHARS = 64;
export const PLUGIN_CHIP_PATH_MAX_CHARS = 1024;

/** 打开方式（清单 `open.kind`）；`none` = 双击不做事。 */
export const PLUGIN_CHIP_OPEN_NONE: Extract<PluginChatChipOpenKind, "none"> = "none";

/** 消息文本里的 marker：`<plugin-chip:["label","pluginId","chipId","ref"]>`。 */
export const PLUGIN_CHIP_MARKER_TAG = "plugin-chip";
export const PLUGIN_CHIP_MARKER_SPLIT_SOURCE = `<${PLUGIN_CHIP_MARKER_TAG}:[^>]+>`;
export const PLUGIN_CHIP_MARKER_RE = new RegExp(`^${PLUGIN_CHIP_MARKER_SPLIT_SOURCE}$`);
/** marker 数组字段数（label, pluginId, chipId, ref）。 */
export const PLUGIN_CHIP_MARKER_FIELD_COUNT = 4;

/** 包裹种类（`data-chat-chip` 的值）。 */
export const PLUGIN_CHIP_KIND: ChatChipKind = "plugin-chip";
/** chip 上承载 `PluginChipRef` JSON 的属性。 */
export const PLUGIN_CHIP_DATA_ATTR = "data-plugin-chip";
/** 输入框里这一次放入的身份（附件联删用），不进正文。 */
export const PLUGIN_CHIP_KEY_ATTR = "data-plugin-chip-key";
/** 随包裹放入的附件 chip 上记着所属包裹的 key。 */
export const PLUGIN_CHIP_OWNER_ATTR = "data-plugin-chip-owner";
/** 文件 chip 上的绝对路径（`createFileChip` 写入），回填时按它把附件接回包裹。 */
export const FILE_PATH_ATTR = "data-file-path";
/** chip 当前状态（ok / disabled / removed），测试与样式钩子。 */
export const PLUGIN_CHIP_STATE_ATTR = "data-plugin-chip-state";

/** 用户段 metadata 里记下发送时的插件包裹（回填时只还原这里列过的 marker）。 */
export const META_PLUGIN_CHIPS = "pluginChips";
/** 每条消息最多带几个包裹（与附件上限同量级，防 metadata 膨胀）。 */
export const PLUGIN_CHIPS_PER_MESSAGE_MAX = 16;
/** 发给宿主的 `SendMessageRequest.plugin_chips` 最多几条（只带有正文或 ref 的包裹）。 */
export const PLUGIN_CHIP_NOTES_PER_REQUEST_MAX = 10;

/** 包裹状态：可用 / 插件已停用 / 插件已卸载。 */
export const PLUGIN_CHIP_STATUS = {
  OK: "ok",
  DISABLED: "disabled",
  REMOVED: "removed",
} as const;
export type PluginChipStatus = (typeof PLUGIN_CHIP_STATUS)[keyof typeof PLUGIN_CHIP_STATUS];

/** 可用包裹：中性底色，语义 token 自带明暗。 */
export const PLUGIN_CHIP_CLASS = `${CHIP_BASE_CLASS} border-line bg-surface-active text-fg-secondary`;
/** 插件停用：虚线、灰。 */
export const PLUGIN_CHIP_OFF_CLASS = `${CHIP_BASE_CLASS} border-dashed border-line-strong bg-transparent text-fg-subtle`;
/** 宿主小标（插件图标缩小，插件去不掉）。 */
export const PLUGIN_CHIP_HOST_MARK_CLASS =
  "inline-flex size-2.5 shrink-0 items-center justify-center overflow-hidden rounded-sm pointer-events-none";
/** 没有自定义图标时宿主小标按正常图标尺寸画。 */
export const PLUGIN_CHIP_HOST_MARK_FULL_CLASS =
  "inline-flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm pointer-events-none";
export const PLUGIN_CHIP_HOST_IMG_CLASS = "size-full object-contain";
export const PLUGIN_CHIP_HOST_ICON_CLASS = "size-full";
/** 插件自定义图标（只走 `<img>`）。 */
export const PLUGIN_CHIP_ICON_CLASS =
  "size-3.5 shrink-0 rounded-sm object-contain pointer-events-none";
/** 失效态图标去色。 */
export const PLUGIN_CHIP_ICON_OFF_CLASS = "grayscale opacity-60";
/** 「未验证」角标。 */
export const PLUGIN_CHIP_UNVERIFIED_CLASS =
  "shrink-0 rounded px-1 text-micro leading-none bg-warning-soft text-warning pointer-events-none";

/** 失败提示：同一入口再失败时覆盖上一条。 */
export const PLUGIN_CHIP_NOTICE_ID = "plugin-chat-chip:insert";
export const PLUGIN_CHIP_NOTICE_MS = 8000;
export const PLUGIN_CHIP_LOG_TAG = "[plugin-chip]";

/** i18n 键（chat 命名空间）。 */
const I18N = "pluginChip.";
export const PLUGIN_CHIP_I18N = {
  UNVERIFIED: `${I18N}unverified`,
  CARD_KIND: `${I18N}card.kind`,
  CARD_PLUGIN: `${I18N}card.plugin`,
  CARD_PUBLISHER: `${I18N}card.publisher`,
  CARD_OPEN: `${I18N}card.open`,
  STATUS_OK: `${I18N}status.ok`,
  STATUS_DISABLED: `${I18N}status.disabled`,
  STATUS_REMOVED: `${I18N}status.removed`,
  ERROR_TITLE: `${I18N}error.title`,
  ERROR_NOT_DECLARED: `${I18N}error.notDeclared`,
  ERROR_PLUGIN_DISABLED: `${I18N}error.pluginDisabled`,
  ERROR_RESOURCE_INVALID: `${I18N}error.resourceInvalid`,
  ERROR_TOO_LARGE: `${I18N}error.tooLarge`,
  ERROR_FAILED: `${I18N}error.failed`,
} as const;

const ERR = PLUGIN_WORKSPACE_ERROR;

/** 宿主错误码 → 提示正文键；其余错误用通用正文。 */
export const PLUGIN_CHIP_ERROR_BODY_KEY: Readonly<Record<string, string>> = {
  [ERR.PLUGIN_CHAT_CHIP_NOT_DECLARED]: PLUGIN_CHIP_I18N.ERROR_NOT_DECLARED,
  [ERR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED]: PLUGIN_CHIP_I18N.ERROR_PLUGIN_DISABLED,
  [ERR.PLUGIN_CHAT_CHIP_RESOURCE_INVALID]: PLUGIN_CHIP_I18N.ERROR_RESOURCE_INVALID,
  [ERR.PLUGIN_CHAT_CHIP_TOO_LARGE]: PLUGIN_CHIP_I18N.ERROR_TOO_LARGE,
};
