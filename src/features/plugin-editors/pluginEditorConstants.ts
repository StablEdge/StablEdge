/** 插件编辑器（方案 §3.4）前端常量。 */

/** 按扩展名记住的选择（本机 UI 偏好，不跨设备同步）。 */
export const PREF_KEY_PLUGIN_EDITOR_CHOICES = "files.pluginEditorChoices";
export const PLUGIN_EDITOR_PREFS_VERSION = 1;

/** 「用默认方式打开」并记住：该扩展名之后不再弹提示框（值由 open-with 解析共用）。 */
export { PLUGIN_CHOICE_REMEMBER_DEFAULT as PLUGIN_EDITOR_REMEMBER_DEFAULT } from "../open-with/openWithTypes";

export const PLUGIN_EDITOR_TOAST_ID_PREFIX = "plugin-editor:";
export const PLUGIN_EDITOR_TOAST_MS = 6000;

/** 插件编辑器需要的 workspace 授权；没授权的编辑器不进候选。 */
export const PLUGIN_EDITOR_REQUIRED_CAPABILITY = "ui.workspace";

/** 离开确认框「保存」等插件写回的上限；超时按失败处理，留在原标签。 */
export const PLUGIN_EDITOR_LEAVE_SAVE_TIMEOUT_MS = 15000;

/** 菜单与提示框里插件项的图标尺寸。 */
export const PLUGIN_EDITOR_ICON_SIZE = 16;

/**
 * 切走后仍保活（iframe 只隐藏、会话不关）的插件编辑器实例上限，含正在显示的。
 * 超出按最久未显示回收；有未保存修改的不回收，全部脏时允许超限（记 warn）。
 */
export const PLUGIN_EDITOR_KEEP_ALIVE_MAX = 5;

/**
 * 保活层的层级：与插件工作区浮层一样压在所有弹窗、菜单（z-20 起）之下。
 * 显示在对话临时预览窗（z-20）里时抬到预览窗之上，仍低于模态框。
 */
export const PLUGIN_EDITOR_LAYER_Z_CLASS = "z-[5]";
export const PLUGIN_EDITOR_LAYER_RAISED_Z_CLASS = "z-[21]";

/** 对话临时预览窗面板的选择器（`ChatPeekLayer` 的 `data-chat-peek`）。 */
export const PLUGIN_EDITOR_PEEK_HOST_SELECTOR = "[data-chat-peek]";

/** 编辑器标签里占位槽、保活层浮动面板上的 data 属性（测试与排查用）。 */
export const PLUGIN_EDITOR_SLOT_ATTR = "data-plugin-editor-slot";
export const PLUGIN_EDITOR_PANE_ATTR = "data-plugin-editor-pane";
export const PLUGIN_EDITOR_PANE_VISIBLE_ATTR = "data-plugin-editor-visible";
