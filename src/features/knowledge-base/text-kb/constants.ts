/** 文本知识库界面常量。结构约定见 `docs/云端文本知识库接入方案.md` 第二、三节。 */

/**
 * 各入口下存放文本知识库的容器目录名（方案 2.4，B4 到位前的过渡方案）。
 * 这是写进 Storage 的对象名、各语言共用，不是界面文案，不走 i18n。
 */
export const TEXT_KB_CONTAINER_NAME = "文本知识库";

/** 列表分页取后端上限，减少请求次数（§5.5 page_size 1～100）。 */
export const TEXT_KB_PAGE_SIZE = 100;
/** 一个知识库最多逐页加载的文档页数；方案 V4 规模为 200 篇，留出余量。 */
export const TEXT_KB_MAX_DOCUMENT_PAGES = 10;
/** 索引状态取自入口级 `op=list`（B5 前无法按知识库过滤），最多翻这么多页。 */
export const TEXT_KB_MAX_STATUS_PAGES = 5;
/** 搜索每次加载条数；前端按知识库过滤后可能少于此数，界面按「加载更多」处理（方案 3.4）。 */
export const TEXT_KB_SEARCH_PAGE_SIZE = 20;
/** `search_blocks` 只查编辑器能定位的结构节点。 */
export const TEXT_KB_BLOCK_NODE_TYPES = ["section", "paragraph", "list_item", "code"] as const;
/** 搜索结果里「文档 / 章节 / 小节」路径的分隔符（符号，各语言通用）。 */
export const TEXT_KB_PATH_SEPARATOR = " / ";

/** 本机最多保留这么多篇文档的个人备注，超出时淘汰最久未改的，避免撑满 localStorage 配额。 */
export const KB_ANNOTATION_MAX_DOCUMENTS = 300;

/** 停止输入后多久自动保存（方案 3.3 防抖自动保存）。 */
export const TEXT_KB_AUTOSAVE_DELAY_MS = 1500;
/** 另存为新文档时追加在原名后的序号起点。 */
export const TEXT_KB_SAVE_AS_FIRST_SUFFIX = 2;
/** 另存为最多尝试的序号个数，用尽仍同名冲突时报错。 */
export const TEXT_KB_SAVE_AS_MAX_ATTEMPTS = 20;

/** 进入左侧目录的最深标题级别：`#####`；`######` 段落标题不进树（方案 3.1）。 */
export const OUTLINE_MAX_LEVEL = 5;

/** 文档树缩进（px），按层级累加。 */
export const TEXT_KB_TREE_INDENT_PX = 12;
export const TEXT_KB_TREE_BASE_PADDING_PX = 8;
export const TEXT_KB_TREE_WIDTH_PX = 260;

/** 导出整库 Markdown：`# 知识库名` + 每篇 `## 文档名` + 正文（方案 2.2）。 */
export const TEXT_KB_EXPORT_EXTENSION = "md";
export const TEXT_KB_EXPORT_FILTER_NAME = "Markdown";

/** 原生文档可在线编辑；上传的文件只读，可被检索（方案第一节）。 */
export const TEXT_KB_DOC_KIND = "doc";
export const TEXT_KB_FILE_KIND = "file";
