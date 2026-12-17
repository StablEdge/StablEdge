/**
 * PPT 批注的格式常量：经典批注（ECMA-376 p:cmLst）与新版批注（MS-PPTX p188:cmLst）。
 * 两种格式的部件、关系类型、内容类型、扩展 URI 都在这里，读写两侧共用。
 */

export const PPTX_COMMENT_FORMAT = Object.freeze({
  NONE: "none",
  LEGACY: "legacy",
  MODERN: "modern",
  MIXED: "mixed",
});

/**
 * 文件里还没有任何批注时新批注写成哪种格式。经典格式 PowerPoint 2010～365 与 WPS 都能看；
 * 新版格式 PowerPoint 2016 / 2019 看不到，但支持「已解决」。改默认只改这一处。
 */
export const PPTX_COMMENT_NEW_FORMAT = PPTX_COMMENT_FORMAT.LEGACY;

export const NS = Object.freeze({
  P: "http://schemas.openxmlformats.org/presentationml/2006/main",
  A: "http://schemas.openxmlformats.org/drawingml/2006/main",
  R: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  P15: "http://schemas.microsoft.com/office/powerpoint/2012/main",
  P188: "http://schemas.microsoft.com/office/powerpoint/2018/8/main",
  PC: "http://schemas.microsoft.com/office/powerpoint/2013/main/command",
  AC: "http://schemas.microsoft.com/office/drawing/2013/main/command",
  RELS: "http://schemas.openxmlformats.org/package/2006/relationships",
  CT: "http://schemas.openxmlformats.org/package/2006/content-types",
});

const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PML = "application/vnd.openxmlformats-officedocument.presentationml";

export const REL_TYPE = Object.freeze({
  SLIDE: `${OFFICE_REL}/slide`,
  LEGACY_AUTHORS: `${OFFICE_REL}/commentAuthors`,
  LEGACY_COMMENTS: `${OFFICE_REL}/comments`,
  MODERN_AUTHORS: "http://schemas.microsoft.com/office/2018/10/relationships/authors",
  MODERN_COMMENTS: "http://schemas.microsoft.com/office/2018/10/relationships/comments",
});

export const CONTENT_TYPE = Object.freeze({
  LEGACY_AUTHORS: `${PML}.commentAuthors+xml`,
  LEGACY_COMMENTS: `${PML}.comments+xml`,
  MODERN_AUTHORS: "application/vnd.ms-powerpoint.authors+xml",
  MODERN_COMMENTS: "application/vnd.ms-powerpoint.comments+xml",
});

export const PART = Object.freeze({
  PRESENTATION: "ppt/presentation.xml",
  CONTENT_TYPES: "[Content_Types].xml",
  LEGACY_AUTHORS: "ppt/commentAuthors.xml",
  MODERN_AUTHORS: "ppt/authors.xml",
  COMMENTS_DIR: "ppt/comments/",
  LEGACY_COMMENT_PREFIX: "comment",
  MODERN_COMMENT_PREFIX: "modernComment_",
  XML_EXT: ".xml",
});

/** 经典批注回复：p:cm/p:extLst/p:ext[@uri] 下的 p15:threadingInfo/p15:parentCm。 */
export const LEGACY_THREADING_EXT_URI = "{C676402C-5697-4E1C-873F-D02D1690AC5C}";
/** 新版批注：幻灯片 p:extLst/p:ext[@uri] 下的 p188:commentRel@r:id。 */
export const MODERN_COMMENT_REL_EXT_URI = "{6950BFC3-D8DA-4A85-94F7-54DA5524770B}";
/** 幻灯片自己的 p14:creationId 所在扩展（新版批注 pc:sldMk@cId 取它）。 */
export const SLIDE_CREATION_ID_RE = /<p14:creationId\b[^>]*\bval="(\d+)"/;

/** 经典批注坐标单位：主单位 576/英寸 = 1/8 磅 = 1587.5 EMU。 */
export const EMU_PER_LEGACY_POS_UNIT = 1587.5;

/** 新版批注 status 里算「已解决」的值（MS-PPTX ST_CommentStatus）。 */
export const MODERN_RESOLVED_STATUSES = Object.freeze(["resolved", "closed"]);
export const MODERN_STATUS_RESOLVED = "resolved";
export const MODERN_PROVIDER_NONE = "None";
/** 锚点 moniker 里不代表对象本身的元素（文档 / 幻灯片 / 文字范围）。 */
export const NON_OBJECT_MONIKERS = Object.freeze(["docMk", "sldMk", "txMk"]);
export const MODERN_ANCHOR_LISTS = Object.freeze(["sldMkLst", "deMkLst", "txMkLst", "unknownAnchor"]);

/** 经典批注作者配色序号（clrIdx）循环上限：PowerPoint 内置 8 色。 */
export const LEGACY_AUTHOR_COLOR_COUNT = 8;
export const LEGACY_FIRST_AUTHOR_ID = 1;
export const LEGACY_FIRST_INDEX = 1;
/** 新版批注锚在幻灯片上、但幻灯片没有 p14:creationId 时写的 cId。 */
export const MODERN_UNKNOWN_CREATION_ID = "0";

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const LINE_BREAK = "\n";
export const DEFAULT_TEXT_LANG = "zh-CN";
