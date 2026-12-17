export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const DOCUMENT_XML = "word/document.xml";
export const DOCUMENT_RELS = "word/_rels/document.xml.rels";
export const STYLES_XML = "word/styles.xml";
export const THEME_XML = "word/theme/theme1.xml";
export const SETTINGS_XML = "word/settings.xml";
export const CONTENT_TYPES = "[Content_Types].xml";
export const REL_TYPE_IMAGE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
export const TWIPS_PER_INCH = 1440;
export const DEFAULT_PAGE_WIDTH_TWIPS = 12240;
export const DEFAULT_PAGE_HEIGHT_TWIPS = 15840;
export const DEFAULT_MARGIN_TWIPS = 1440;

/**
 * 修订 / 批注作者名：调用方传入，不写死。界面编辑传登录显示名；Agent 固定传这个常量
 * （宿主镜像 `src-tauri/src/office_worker/docx_review_ops.rs::DOCX_AGENT_REVISION_AUTHOR`）。
 */
export const AGENT_REVISION_AUTHOR = "StablEdge Agent";
