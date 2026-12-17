/**
 * `/storage/documents` 与创建 `doc` 的字段约束。数值逐条取自
 * 《Storage API 接口文档》§5.1（字段约束）、§5.2、§5.3，改动前先核对后端口径。
 * 客户端只做与文档一致的前置校验，避免发出必然 422 的请求；最终以后端为准。
 */

import type { DocumentNodeType } from "./storageDocumentsTypes";

export const STORAGE_DOCUMENTS_PATH = "/storage/documents";

/** §4.6 `node_type` 的合法取值，供 `search_blocks.node_types` 前置校验。 */
export const DOCUMENT_NODE_TYPES: readonly DocumentNodeType[] = [
  "document",
  "section",
  "paragraph",
  "list_item",
  "code",
  "text_chunk",
];

/** 客户端前置校验失败时没有 HTTP 响应，`httpStatus` 记 0（与路由不可用一致）。 */
export const CLIENT_VALIDATION_HTTP_STATUS = 0;

/** `q` 长度 1～100。 */
export const DOCUMENTS_QUERY_MAX_LENGTH = 100;
/** `object_uuids` 1～20 个。 */
export const DOCUMENTS_TEXT_PACK_MAX_OBJECTS = 20;
/** `node_types` 最多 8 项。 */
export const DOCUMENTS_NODE_TYPES_MAX = 8;
/** `heading_prefix` 最多 8 项、每项 1～200 字符。 */
export const DOCUMENTS_HEADING_PREFIX_MAX_ITEMS = 8;
export const DOCUMENTS_HEADING_PREFIX_MAX_LENGTH = 200;
/** `block_id` 1～64 字符，只允许 `[A-Za-z0-9_-]`。 */
export const DOCUMENTS_BLOCK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** `page ≥ 1`，`page_size` 1～100，默认 20。 */
export const DOCUMENTS_MIN_PAGE = 1;
export const DOCUMENTS_DEFAULT_PAGE_SIZE = 20;
export const DOCUMENTS_MAX_PAGE_SIZE = 100;
/** `object_uuid` / `parent_uuid` / `object_uuids[]` 为 32 位十六进制 UUID。 */
export const STORAGE_UUID_PATTERN = /^[0-9a-fA-F]{32}$/;
/** `name` 去首尾空白后 1～255 字符（§5.2 / §5.3）。 */
export const DOCUMENT_NAME_MAX_LENGTH = 255;
/** `content_md` 最大 1000000 字符（§5.2 / §5.3）。 */
export const DOCUMENT_CONTENT_MAX_LENGTH = 1_000_000;
/** `text_pack` 单次累计上限 300000 字符（服务端截断，客户端仅用于展示说明）。 */
export const DOCUMENTS_TEXT_PACK_CHAR_LIMIT = 300_000;
/** `op=tree` 单次最多 2000 个节点，超出截断且不分页。 */
export const DOCUMENTS_TREE_NODE_LIMIT = 2000;
