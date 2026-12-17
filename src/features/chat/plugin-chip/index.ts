/**
 * 插件对话包裹（0.4.6）对外接口（草案 §4）：示例卡「引入」、插件界面 `chat.insertChip`、
 * 拖拽三个入口都从这里引。
 *
 * 气泡与悬停卡组件（PluginChipPill / PluginChipCard）不从这里转出：它们要按声明打开插件位置，
 * 会带进插件工作区与对话 stores；三个插入入口（含输入框一侧的拖拽落点）不该把它们带进来。
 * 渲染方直接引组件文件。
 */
export type {
  PluginChatChip,
  PluginChatChipAttachment,
  PluginChatChipDecl,
  PluginChatChipOpenKind,
  PluginChatChipOpenView,
  PluginChatChipOverrides,
  PluginChipNote,
  PluginChipRequest,
  PluginStarterInsert,
} from "./hostTypes";
export { resolvePluginChip } from "./pluginChipHost";
export {
  composerForThread,
  insertPluginChip,
  insertPluginChipRequest,
  normalizeChipRange,
  type PluginChipTarget,
} from "./pluginChipInsert";
export { createPluginChipElement } from "./pluginChipElement";
export { findPluginChipDecl } from "./pluginChipDecls";
export { useComposerAttachmentSink } from "./pluginChipAttachments";
export {
  CHAT_CHIP_DRAFT_THREAD_ID,
  PLUGIN_CHIP_FILES_MAX,
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
} from "./constants";
