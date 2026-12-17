//! Storage 契约与知识库装配用到的常量。数值逐条对齐前端
//! `src/api/storageConstants.ts`、`storageDocumentsConstants.ts`、
//! `src/features/knowledge-base/text-kb/constants.ts` 与 `mobile-companion/bridgeKb.ts`，
//! 改动前先核对前端与《Storage API 接口文档》。

use std::time::Duration;

// ── 路径（拼在租约 `backend_url` 后面，与 `cloud_open::fetch` 同一前缀） ──
pub(crate) const STORAGE_PATH: &str = "/api/v1/storage";
pub(crate) const FOLDERS_PATH: &str = "/folders";
pub(crate) const OBJECTS_PATH: &str = "/objects";
pub(crate) const SEARCH_PATH: &str = "/search";
pub(crate) const DOCUMENTS_PATH: &str = "/documents";
pub(crate) const OBJECT_PATH: &str = "/object";
pub(crate) const PATH_SEPARATOR: &str = "/";
/// 正文与删除前的对象本身：`GET /storage?object_uuid=…`。
pub(crate) const CONTENT_PATH: &str = "";
/// 新建目录与原生文档：`POST /storage`（前端 `createStorageFolder` / `createStorageDocument`）。
pub(crate) const CREATE_PATH: &str = "";
/// 错误 message 里点名的请求字段（与前端前置校验同文）。
pub(crate) const FIELD_OBJECT_UUID: &str = "object_uuid";
pub(crate) const FIELD_FOLDER_UUID: &str = "folder_uuid";
pub(crate) const FIELD_PARENT_UUID: &str = "parent_uuid";

// ── 请求头 ──
pub(crate) const REQUEST_ID_HEADER: &str = "X-Request-Id";
pub(crate) const CONTENT_TYPE_JSON: &str = "application/json";
pub(crate) const BEARER_PREFIX: &str = "Bearer ";

// ── 信封与 HTTP 状态（Storage API §3，前端 `storageConstants.ts:31-54`） ──
pub(crate) const STORAGE_CODE_OK: i64 = 0;
/// 企业未授权：前端归为未登录。
pub(crate) const STORAGE_CODE_ENTERPRISE_UNAUTHORIZED: i64 = 5501;
pub(crate) const STORAGE_CODE_REAL_NAME_REQUIRED: i64 = 4501;
/// 沿用前端映射：与 4501 同样按「需要实名」处理。
pub(crate) const STORAGE_CODE_REAL_NAME_ALT: i64 = 4506;
pub(crate) const HTTP_UNAUTHORIZED: u16 = 401;
pub(crate) const HTTP_FORBIDDEN: u16 = 403;
pub(crate) const HTTP_NOT_FOUND: u16 = 404;
pub(crate) const HTTP_CONFLICT: u16 = 409;
pub(crate) const HTTP_PAYLOAD_TOO_LARGE: u16 = 413;
pub(crate) const HTTP_UNPROCESSABLE: u16 = 422;
pub(crate) const HTTP_SERVER_ERROR_MIN: u16 = 500;
/// 没有 HTTP 响应（前置校验、网络失败、租约失败）时记录的状态。
pub(crate) const NO_HTTP_STATUS: u16 = 0;
/// 信封字段名。
pub(crate) const ENVELOPE_CODE: &str = "code";
pub(crate) const ENVELOPE_MESSAGE: &str = "message";
pub(crate) const ENVELOPE_DATA: &str = "data";

// ── 超时与租约 ──
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 单次读取的等待；下载走同一个客户端，不限总时长，只限两次读之间的间隔。
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// 单个 Storage 请求的总时长缺省值（`KbClient::from_broker` 的第二个参数）。
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// 一帧的截止时间：由调用方（mobile 路由）在外面包 `tokio::time::timeout`。
pub const FRAME_DEADLINE: Duration = Duration::from_secs(30);
/// 平时取租约要求的最小剩余有效期。
pub(crate) const LEASE_MINIMUM_TTL_SECS: i64 = 60;
/// 401 后再要一份时用 broker 允许的最大 TTL，逼它真的轮转（先例 `sync/push/runtime.rs`）。
pub(crate) const LEASE_RENEW_TTL_SECS: i64 = 600;

// ── 分页 ──
pub(crate) const FIRST_PAGE: u64 = 1;
pub(crate) const DEFAULT_PAGE_SIZE: u64 = 50;
pub(crate) const MAX_PAGE_SIZE: u64 = 100;
pub(crate) const DEFAULT_DOC_OFFSET: u64 = 0;
/// `kb.doc` 每页正文 JSON 转义后的 UTF-8 字节上限，帧在 64 KiB 出站上限内。
pub(crate) const DOC_PAGE_BYTES: usize = 48 * 1024;
/// 每页起始取多少个 UTF-16 码元：最坏每码元 3 字节。
pub(crate) const DOC_PAGE_UNITS: usize = DOC_PAGE_BYTES / 3;
/// 超出字节上限时每轮缩到原来的 4/5（前端 `* 0.8` 后取整）。
pub(crate) const DOC_PAGE_SHRINK_NUM: usize = 4;
pub(crate) const DOC_PAGE_SHRINK_DEN: usize = 5;

// ── 文本与索引 ──
pub(crate) const SNIPPET_CHARS: usize = 200;
pub(crate) const ELLIPSIS: &str = "…";
/// 搜索用的「文档 → 所属知识库」索引缓存时长。
pub(crate) const INDEX_TTL: Duration = Duration::from_secs(60);
/// 列表分页取后端上限，减少请求次数。
pub(crate) const STORAGE_PAGE_SIZE: u64 = 100;
/// 一个知识库最多逐页加载的页数。
pub(crate) const MAX_DOCUMENT_PAGES: u64 = 10;
/// 容器查找与索引状态最多翻的页数。
pub(crate) const MAX_STATUS_PAGES: u64 = 5;
pub(crate) const SEARCH_PAGE_SIZE: u64 = 20;
/// `search_blocks` 只查编辑器能定位的结构节点。
pub(crate) const BLOCK_NODE_TYPES: [&str; 4] = ["section", "paragraph", "list_item", "code"];
/// 搜索结果里标题路径的分隔符（符号，各语言通用）。
pub(crate) const HEADING_PATH_SEPARATOR: &str = " / ";
/// 前置校验上限（Storage API §5.1 / §5.2 / §5.3）。
pub(crate) const QUERY_MAX_UNITS: usize = 100;
pub(crate) const UUID_HEX_LEN: usize = 32;
pub(crate) const DOCUMENT_NAME_MAX_CHARS: usize = 255;
pub(crate) const DOCUMENT_CONTENT_MAX_CHARS: usize = 1_000_000;
/// `fetch` 的 `text()` 会去掉开头的 BOM，这里同样处理。
pub(crate) const UTF8_BOM: &str = "\u{feff}";

// ── 对象种类与文本知识库 ──
pub(crate) const KIND_DOC: &str = "doc";
pub(crate) const KIND_FILE: &str = "file";
pub(crate) const KIND_FOLDER: &str = "folder";
/// 各入口下存放文本知识库的容器目录名。这是写进 Storage 的对象名、各语言共用，
/// 与前端 `TEXT_KB_CONTAINER_NAME` 同值，不是界面文案，不走 i18n。
pub(crate) const TEXT_KB_CONTAINER_NAME: &str = "文本知识库";

// ── `/storage/documents` 的 op 与字段 ──
pub(crate) const OP_TREE: &str = "tree";
pub(crate) const OP_LIST: &str = "list";
pub(crate) const OP_SEARCH: &str = "search";
pub(crate) const OP_SEARCH_BLOCKS: &str = "search_blocks";
pub(crate) const OP_RENAME: &str = "rename";
pub(crate) const OP_UPDATE_CONTENT: &str = "update_content";

// ── 正文与下载 ──
pub(crate) const DISPOSITION_INLINE: &str = "inline";
pub(crate) const REPRESENTATION_ORIGINAL: &str = "original";
/// 手机下载单文件上限 20 MB（与前端 `bridgeKbDownload.ts` 一致）。
pub const KB_MAX_DOWNLOAD_BYTES: u64 = 20 * 1024 * 1024;
pub(crate) const BYTES_PER_MB: u64 = 1024 * 1024;
pub(crate) const DEFAULT_MIME: &str = "application/octet-stream";
