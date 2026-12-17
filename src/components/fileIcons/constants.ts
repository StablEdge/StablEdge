/** 文件类型图标默认像素尺寸（文件树 / 输入框附件 / 新建文件统一使用）。 */
export const FILE_ICON_DEFAULT_SIZE = 16;

/**
 * 整名特例（小写文件全名 -> 图标基名）：无法由扩展名推出的文件。
 * 扩展名映射见 `fileIcons.generated.ts` 的 `EXT_TO_ICON`（单一来源）。
 */
export const SPECIAL_FILE_NAMES: Record<string, string> = {
  "cmakelists.txt": "cmake",
};
