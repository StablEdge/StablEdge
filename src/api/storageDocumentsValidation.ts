/**
 * `/storage/documents` 与创建 `doc` 的客户端前置校验。规则只取文档写明的约束
 * （§5.1 字段约束、§5.2、§5.3），失败时抛出 `code=422` 的 StorageApiError，
 * 由 classifyStorageError 归为 `validation`，与后端 422 走同一套文案。
 */
import { HTTP_UNPROCESSABLE } from "./storageConstants";
import {
  CLIENT_VALIDATION_HTTP_STATUS,
  DOCUMENT_CONTENT_MAX_LENGTH,
  DOCUMENT_NAME_MAX_LENGTH,
  DOCUMENT_NODE_TYPES,
  DOCUMENTS_BLOCK_ID_PATTERN,
  DOCUMENTS_HEADING_PREFIX_MAX_ITEMS,
  DOCUMENTS_HEADING_PREFIX_MAX_LENGTH,
  DOCUMENTS_MAX_PAGE_SIZE,
  DOCUMENTS_MIN_PAGE,
  DOCUMENTS_NODE_TYPES_MAX,
  DOCUMENTS_QUERY_MAX_LENGTH,
  DOCUMENTS_TEXT_PACK_MAX_OBJECTS,
  STORAGE_UUID_PATTERN,
} from "./storageDocumentsConstants";
import type { DocumentNodeType, DocumentPaging } from "./storageDocumentsTypes";
import { StorageApiError } from "./storageErrors";

export function invalidDocumentsArgument(message: string): never {
  throw new StorageApiError(HTTP_UNPROCESSABLE, CLIENT_VALIDATION_HTTP_STATUS, message);
}

/** 文档写明为 32 位十六进制的字段。 */
export function assertStorageUuid(value: string, field: string): void {
  if (typeof value !== "string" || !STORAGE_UUID_PATTERN.test(value)) {
    invalidDocumentsArgument(`${field} must be a 32-character hex uuid`);
  }
}

/** 文档未写明格式、只要求提供的标识字段（如 outline 的 `object_uuid`）。 */
export function assertNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.length === 0) {
    invalidDocumentsArgument(`${field} is required`);
  }
}

/** `q` 1～100 字符；不 trim：纯空白由后端判为“无有效 token”并返回空分页。 */
export function assertQuery(q: string): void {
  if (typeof q !== "string" || q.length === 0 || q.length > DOCUMENTS_QUERY_MAX_LENGTH) {
    invalidDocumentsArgument(`q length must be 1-${DOCUMENTS_QUERY_MAX_LENGTH}`);
  }
}

/** 校验并转换分页参数；未提供的字段不出现在结果里（请求体禁止多余字段/null）。 */
export function pagingBody(paging: DocumentPaging = {}): { page?: number; page_size?: number } {
  const body: { page?: number; page_size?: number } = {};
  if (paging.page !== undefined) {
    if (!Number.isInteger(paging.page) || paging.page < DOCUMENTS_MIN_PAGE) {
      invalidDocumentsArgument(`page must be an integer >= ${DOCUMENTS_MIN_PAGE}`);
    }
    body.page = paging.page;
  }
  if (paging.pageSize !== undefined) {
    const size = paging.pageSize;
    if (!Number.isInteger(size) || size < DOCUMENTS_MIN_PAGE || size > DOCUMENTS_MAX_PAGE_SIZE) {
      invalidDocumentsArgument(`page_size must be an integer 1-${DOCUMENTS_MAX_PAGE_SIZE}`);
    }
    body.page_size = size;
  }
  return body;
}

export function assertTextPackUuids(objectUuids: readonly string[]): void {
  if (
    !Array.isArray(objectUuids) ||
    objectUuids.length === 0 ||
    objectUuids.length > DOCUMENTS_TEXT_PACK_MAX_OBJECTS
  ) {
    invalidDocumentsArgument(
      `object_uuids must contain 1-${DOCUMENTS_TEXT_PACK_MAX_OBJECTS} items`,
    );
  }
  objectUuids.forEach((uuid) => assertStorageUuid(uuid, "object_uuids[]"));
}

export function assertNodeTypes(nodeTypes: readonly DocumentNodeType[]): void {
  if (!Array.isArray(nodeTypes) || nodeTypes.length > DOCUMENTS_NODE_TYPES_MAX) {
    invalidDocumentsArgument(`node_types must contain at most ${DOCUMENTS_NODE_TYPES_MAX} items`);
  }
  for (const type of nodeTypes) {
    if (!DOCUMENT_NODE_TYPES.includes(type)) invalidDocumentsArgument(`unknown node_type: ${type}`);
  }
}

export function assertHeadingPrefix(headingPrefix: readonly string[]): void {
  if (!Array.isArray(headingPrefix) || headingPrefix.length > DOCUMENTS_HEADING_PREFIX_MAX_ITEMS) {
    invalidDocumentsArgument(
      `heading_prefix must contain at most ${DOCUMENTS_HEADING_PREFIX_MAX_ITEMS} items`,
    );
  }
  for (const heading of headingPrefix) {
    if (
      typeof heading !== "string" ||
      heading.length === 0 ||
      heading.length > DOCUMENTS_HEADING_PREFIX_MAX_LENGTH
    ) {
      invalidDocumentsArgument(
        `heading_prefix items must be 1-${DOCUMENTS_HEADING_PREFIX_MAX_LENGTH} characters`,
      );
    }
  }
}

export function assertBlockId(blockId: string): void {
  if (typeof blockId !== "string" || !DOCUMENTS_BLOCK_ID_PATTERN.test(blockId)) {
    invalidDocumentsArgument("block_id must match [A-Za-z0-9_-]{1,64}");
  }
}

/** `name` 去首尾空白后 1～255 字符；名称段的字符规则（`/`、`..` 等）交给后端判定。 */
export function assertDocumentName(name: string): void {
  const length = typeof name === "string" ? name.trim().length : 0;
  if (length === 0 || length > DOCUMENT_NAME_MAX_LENGTH) {
    invalidDocumentsArgument(`name length must be 1-${DOCUMENT_NAME_MAX_LENGTH} after trim`);
  }
}

/**
 * `content_md` 最多 1000000 字符。后端按 Unicode 码点计数，JS `length` 按 UTF-16 码元，
 * 只有码元数超限时才按码点复核，避免含表情等字符的正文被误拒。
 */
export function assertDocumentContent(contentMd: string): void {
  if (typeof contentMd !== "string") invalidDocumentsArgument("content_md must be a string");
  if (contentMd.length <= DOCUMENT_CONTENT_MAX_LENGTH) return;
  if (Array.from(contentMd).length > DOCUMENT_CONTENT_MAX_LENGTH) {
    invalidDocumentsArgument(
      `content_md must be at most ${DOCUMENT_CONTENT_MAX_LENGTH} characters`,
    );
  }
}
