/** 插件对话包裹：桥方法 `chat.insert_chip` 的前端处理器，以及示例卡「引入」共用的落点与错误码判断。 */
export {
  CHAT_CHIP_DRAFT_THREAD_ID,
  CHAT_CHIP_LOG_TAG,
  PLUGIN_CHAT_CHIP_ERROR_CODES,
  type PluginChatChipErrorCode,
} from "./constants";
export { chatChipErrorCodeOf, toChatChipBridgeError } from "./chatChipErrors";
export {
  chatChipComposerTarget,
  chatChipTargetThread,
  chatChipThreadId,
  type ChatChipComposerTarget,
} from "./chatChipTarget";
export { chatChipRequestOf, insertChatChipFromBridge, type ChatChipBridgeCall } from "./insertChip";
export { installChatChipBridgeHandler } from "./installChatChipBridge";
