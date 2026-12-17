/**
 * Office 人工保存 / 未保存检查的常量（0.4.5 任务四十五 45-1）。
 *
 * 「未保存」是编辑器本地的脏状态：不进 pending-edits，也不写 edit_cache。
 */

/** 宿主 `commands/office.rs::OFFICE_MANUAL_SAVE_ACTION` 的前端镜像（版本记录里的 actionName）。 */
export const OFFICE_MANUAL_SAVE_ACTION = "manual_save";

/** 宿主 `office_version/constants.rs::PRE_RESTORE_ACTION_NAME` 的前端镜像。 */
export const OFFICE_PRE_RESTORE_ACTION = "pre_restore";

/** 宿主 `office_version/constants.rs::PRE_WRITE_ACTION_NAME` 的前端镜像：Agent 第一次写之前的原文件。 */
export const OFFICE_PRE_WRITE_ACTION = "pre_write";

/**
 * 切走标签后保留的草稿份数上限。
 *
 * 编辑区只挂载激活标签，切走即卸载；草稿按最近使用排序，超出时丢最旧的一份
 * （同时清掉该标签的未保存标记并告警），防止大文档模型在内存里无限累积。
 */
export const OFFICE_DRAFT_CACHE_MAX = 16;

/**
 * Office 编辑器根节点的标记属性。关闭 / 保存前要让其中正在编辑的输入失焦提交
 * （PPTX / DOCX 段落、XLSX 公式栏都在失焦时才写进模型）。
 */
export const OFFICE_EDITOR_ATTR = "data-office-editor";

/**
 * 编辑器里「键盘落脚点」的标记属性：保存、关闭查找条或菜单之后，悬空的焦点还给带这个标记的
 * 节点（节点本身要可聚焦）。没有标记时的查找顺序见 `officeEditorFocus.ts`。
 */
export const OFFICE_FOCUS_HOME_ATTR = "data-office-focus-home";

/** 保存快捷键的字母（配合 Ctrl / Cmd）。 */
export const OFFICE_SAVE_SHORTCUT_KEY = "s";

export const OFFICE_DOC_KIND = {
  PPTX: "pptx",
  DOCX: "docx",
  XLSX: "xlsx",
} as const;

export type OfficeDocKind = (typeof OFFICE_DOC_KIND)[keyof typeof OFFICE_DOC_KIND];
