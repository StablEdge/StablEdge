/**
 * 拖拽调用插件对话包裹接口的唯一入口：类型、函数与常量都从 `../plugin-chip` 转出，
 * 拖拽代码只经本文件引用，方便集中替换与在测试里整体 mock。
 * - `insertPluginChipRequest`：resolve + 按坐标定光标 + 插入；宿主拒绝返回 false，不发送。
 * - `findPluginChipDecl`：查声明，null 即未声明，拖拽按 `PLUGIN_CHAT_CHIP_NOT_DECLARED` 拒绝。
 * - `createPluginChipElement`：和输入框里同款的包裹 DOM，供跟随预览使用。
 */
export type {
  PluginChatChip,
  PluginChatChipAttachment,
  PluginChatChipDecl,
  PluginChatChipOverrides,
  PluginChipRequest,
  PluginChipTarget,
} from "../plugin-chip";
export {
  CHAT_CHIP_DRAFT_THREAD_ID,
  createPluginChipElement,
  findPluginChipDecl,
  insertPluginChipRequest,
} from "../plugin-chip";
