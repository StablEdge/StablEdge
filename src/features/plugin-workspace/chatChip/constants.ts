/**
 * 插件对话包裹（0.4.6 草案 §2、§3）在前端的常量：错误码集合、桥参数字段名、日志标签。
 *
 * 方法名用生成的 `PLUGIN_WORKSPACE_METHOD.CHAT_INSERT_CHIP`，错误码用生成的
 * `PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_*`；这里只把包裹自己的几种码收成一组，不再写字面量。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";

/**
 * 包裹自己的错误码：宿主 `plugin_chat_chip_resolve` 的四种（未声明、插件停用、资源无效、太大），
 * 加上本处理器的「落点没有输入框」。
 */
export const PLUGIN_CHAT_CHIP_ERROR_CODES = [
  PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED,
  PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED,
  PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_RESOURCE_INVALID,
  PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_TOO_LARGE,
  PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NO_COMPOSER,
] as const;

export type PluginChatChipErrorCode = (typeof PLUGIN_CHAT_CHIP_ERROR_CODES)[number];

/** 新对话草稿还没有对话 id：和用户自己加附件（`useChatAttachments`）一样传空串。 */
export const CHAT_CHIP_DRAFT_THREAD_ID = "";

/** 桥方法成功时回给插件的结果。 */
export const CHAT_CHIP_INSERTED_RESULT = { inserted: true } as const;

/** 桥参数里的字段名（snake_case 与注册表一致）。 */
export const CHAT_CHIP_PARAM = {
  CHIP: "chip",
  LABEL: "label",
  REF: "ref",
  TEXT: "text",
  FILES: "files",
} as const;

export const CHAT_CHIP_LOG_TAG = "[plugin-chat-chip]";
