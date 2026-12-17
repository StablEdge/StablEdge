/** 项目内分组整组拖动换位（0051）的标记属性。 */

/** 分组排序范围：项目抽屉的内容区，只在同一个项目的分组之间换位；值为项目 uuid。 */
export const SIDEBAR_FOLDER_SORT_LIST_ATTR = "data-folder-sort-list";
/** 一个可排序分组（整块，含展开的对话）；值为分组 id。 */
export const SIDEBAR_FOLDER_SORT_ITEM_ATTR = "data-folder-sort-item";
/** 分组标题行（拖动手柄）；落点以它的竖直中线为界。 */
export const SIDEBAR_FOLDER_SORT_HANDLE_ATTR = "data-folder-sort-handle";

/**
 * 分组镜像全量拉取失败后，这么久内不再重拉：手机随行每次推送都会顺手 `ensureLoaded`，
 * 宿主不可用时不能每次推送都打一遍宿主。
 */
export const SIDEBAR_FOLDER_LOAD_RETRY_MS = 5000;
/** 分组写入宿主失败的轻提示（乐观改动随后按宿主退回）。 */
export const SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID = "sidebar-folder-host-failed";
