/** 拖拽列宽的下限：再窄表头文字会被挤成竖排。 */
export const TABLE_MIN_COLUMN_WIDTH_PX = 64;
/** 复制成功后按钮保持「已复制」的时长。 */
export const TABLE_COPIED_FEEDBACK_MS = 1500;
/** 下载文件名前缀与扩展名；加 BOM 让 Excel 按 UTF-8 打开中文不乱码。 */
export const TABLE_CSV_FILE_PREFIX = "table";
export const TABLE_CSV_EXTENSION = "csv";
export const TABLE_CSV_BOM = "\ufeff";
export const TABLE_TOOLBAR_ICON_SIZE = 14;
/** 未手动拖过列宽时表格铺满卡片。 */
export const TABLE_AUTO_WIDTH = "100%";
/** 单元格里图片失败占位的图标尺寸。 */
export const TABLE_CELL_ICON_SIZE = 14;
/**
 * Markdown 图片在 DOM 上记下的原始地址与替代文字。显示用的 `src` 可能已换成 data URL，
 * 复制 / 导出表格时按这两个属性写「替代文字 (路径)」。
 */
export const MARKDOWN_IMAGE_SOURCE_ATTR = "data-md-image-src";
export const MARKDOWN_IMAGE_ALT_ATTR = "data-md-image-alt";
