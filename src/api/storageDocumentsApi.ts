/**
 * 云端文本知识库接口层：`POST/PATCH /storage/documents`（§5.1、§5.2）与创建 `doc`（§5.3）。
 * 只覆盖文档已定义的动作；正文读取、版本前置条件等未定义能力见差异与依赖清单，不在此猜测实现。
 *
 * 请求体禁止额外字段（否则 422），因此可选字段未提供时直接省略，绝不发送 `null` / `undefined`。
 * 所有导出方法都是 async：前置校验失败以 rejected Promise 返回，而不是同步抛出。
 */
import { storageJson } from "./storageClient";
import { STORAGE_PREFIX } from "./storageConstants";
import {
  DOCUMENTS_DEFAULT_PAGE_SIZE,
  DOCUMENTS_MIN_PAGE,
  STORAGE_DOCUMENTS_PATH,
} from "./storageDocumentsConstants";
import type {
  BacklinkTarget,
  DocumentBacklink,
  DocumentBlockHit,
  DocumentItem,
  DocumentListGroup,
  DocumentNodeType,
  DocumentOutline,
  DocumentPage,
  DocumentPaging,
  DocumentSearchItem,
  KnowledgeTree,
  StorageWrittenObject,
  TextPackResult,
} from "./storageDocumentsTypes";
import {
  assertBlockId,
  assertDocumentContent,
  assertDocumentName,
  assertHeadingPrefix,
  assertNodeTypes,
  assertNonEmpty,
  assertQuery,
  assertStorageUuid,
  assertTextPackUuids,
  invalidDocumentsArgument,
  pagingBody,
} from "./storageDocumentsValidation";

export interface DocumentSearchOptions extends DocumentPaging {
  folderUuid?: string;
}

export interface DocumentBlockSearchOptions extends DocumentSearchOptions {
  nodeTypes?: DocumentNodeType[];
  headingPrefix?: string[];
}

type DocumentsReadOp =
  | "list"
  | "search"
  | "text_pack"
  | "tree"
  | "outline"
  | "search_blocks"
  | "backlinks";
type DocumentsWriteOp = "update_content" | "rename" | "move" | "reorder";

/** `op=reorder` 的锚点：放到某个同级对象之前或之后，二选一。 */
export type ReorderAnchor = { beforeUuid: string } | { afterUuid: string };

/**
 * 写入前提原样回传（§5.2）：不重新格式化、不自行比较。没有基准时不发送该字段，
 * 请求体禁止 `null`。
 */
function expectedField(expectedUpdatedAt: string | null | undefined): {
  expected_updated_at?: string;
} {
  return typeof expectedUpdatedAt === "string" && expectedUpdatedAt.length > 0
    ? { expected_updated_at: expectedUpdatedAt }
    : {};
}

function postDocuments<T>(op: DocumentsReadOp, fields: Record<string, unknown> = {}): Promise<T> {
  return storageJson<T>(STORAGE_DOCUMENTS_PATH, { method: "POST", body: { op, ...fields } });
}

function patchDocuments(
  op: DocumentsWriteOp,
  fields: Record<string, unknown>,
): Promise<StorageWrittenObject> {
  return storageJson<StorageWrittenObject>(STORAGE_DOCUMENTS_PATH, {
    method: "PATCH",
    body: { op, ...fields },
  });
}

/** `folder_uuid` 文档未写格式约束：只在提供时校验非空并透传，不可见时后端返回空集合。 */
function folderField(folderUuid: string | undefined): { folder_uuid?: string } {
  if (folderUuid === undefined) return {};
  assertNonEmpty(folderUuid, "folder_uuid");
  return { folder_uuid: folderUuid };
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

/** 分页响应兜底：缺失时 `page` / `page_size` 回落到请求值，再回落到文档默认值（1 / 20）。 */
function normalizePage<T>(
  data: Partial<DocumentPage<T>> | null | undefined,
  request: { page?: number; page_size?: number },
): DocumentPage<T> {
  const items = asArray<T>(data?.items);
  return {
    items,
    total: asNumber(data?.total, items.length),
    page: asNumber(data?.page, request.page ?? DOCUMENTS_MIN_PAGE),
    page_size: asNumber(data?.page_size, request.page_size ?? DOCUMENTS_DEFAULT_PAGE_SIZE),
  };
}

/** `op=list` 不带 `folder_uuid`：按可见知识库入口分组，每组附前 5 条预览。 */
export async function listDocumentGroups(): Promise<DocumentListGroup[]> {
  const data = await postDocuments<{ groups?: unknown } | null>("list");
  return asArray<DocumentListGroup>(data?.groups);
}

/** `op=list` 指定 `folder_uuid`：该入口下的文档分页（含上传文件与 `doc`）。 */
export async function listDocuments(
  folderUuid: string,
  paging: DocumentPaging = {},
): Promise<DocumentPage<DocumentItem>> {
  assertNonEmpty(folderUuid, "folder_uuid");
  const page = pagingBody(paging);
  const data = await postDocuments<Partial<DocumentPage<DocumentItem>>>("list", {
    folder_uuid: folderUuid,
    ...page,
  });
  return normalizePage(data, page);
}

/** `op=search`：全文检索，`highlight` 已由服务端 HTML 转义，可直接按 HTML 渲染。 */
export async function searchDocuments(
  q: string,
  options: DocumentSearchOptions = {},
): Promise<DocumentPage<DocumentSearchItem>> {
  assertQuery(q);
  const page = pagingBody(options);
  const data = await postDocuments<Partial<DocumentPage<DocumentSearchItem>>>("search", {
    q,
    ...folderField(options.folderUuid),
    ...page,
  });
  return normalizePage(data, page);
}

/** `op=text_pack`：批量取已抽取正文（1～20 个，服务端去重并累计截断）。 */
export async function getDocumentsTextPack(
  objectUuids: readonly string[],
): Promise<TextPackResult> {
  assertTextPackUuids(objectUuids);
  const data = await postDocuments<Partial<TextPackResult> | null>("text_pack", {
    object_uuids: [...objectUuids],
  });
  return {
    items: asArray(data?.items),
    skipped: asArray(data?.skipped),
    total_chars: asNumber(data?.total_chars, 0),
    truncated_by_limit: data?.truncated_by_limit === true,
  };
}

/** `op=tree`：知识库对象树（不分页，超过节点上限时 `truncated=true`）。 */
export async function getKnowledgeTree(folderUuid?: string): Promise<KnowledgeTree> {
  const data = await postDocuments<Partial<KnowledgeTree> | null>("tree", folderField(folderUuid));
  const items = asArray<KnowledgeTree["items"][number]>(data?.items);
  return {
    items,
    total: asNumber(data?.total, 0),
    truncated: data?.truncated === true,
  };
}

/** `op=outline`：单个文档的结构节点（不分页，目标不可见时为空集合）。 */
export async function getDocumentOutline(objectUuid: string): Promise<DocumentOutline> {
  assertNonEmpty(objectUuid, "object_uuid");
  const data = await postDocuments<Partial<DocumentOutline> | null>("outline", {
    object_uuid: objectUuid,
  });
  const items = asArray<DocumentOutline["items"][number]>(data?.items);
  return { items, total: asNumber(data?.total, items.length) };
}

/** `op=search_blocks`：按结构节点检索，可限定节点类型与祖先标题前缀。 */
export async function searchDocumentBlocks(
  q: string,
  options: DocumentBlockSearchOptions = {},
): Promise<DocumentPage<DocumentBlockHit>> {
  assertQuery(q);
  const fields: Record<string, unknown> = { q, ...folderField(options.folderUuid) };
  if (options.nodeTypes !== undefined) {
    assertNodeTypes(options.nodeTypes);
    fields.node_types = [...options.nodeTypes];
  }
  if (options.headingPrefix !== undefined) {
    assertHeadingPrefix(options.headingPrefix);
    fields.heading_prefix = [...options.headingPrefix];
  }
  const page = pagingBody(options);
  const data = await postDocuments<Partial<DocumentPage<DocumentBlockHit>>>("search_blocks", {
    ...fields,
    ...page,
  });
  return normalizePage(data, page);
}

/** 三选一目标转成请求字段；同时给出多个或一个都没有时按文档判为 422。 */
function backlinkTargetField(target: BacklinkTarget): Record<string, string> {
  const raw = target as Partial<Record<"objectUuid" | "nodeUuid" | "blockId", string>>;
  const provided = (["objectUuid", "nodeUuid", "blockId"] as const).filter(
    (key) => raw[key] !== undefined,
  );
  if (provided.length !== 1) {
    invalidDocumentsArgument("exactly one of object_uuid, node_uuid, block_id is required");
  }
  const [key] = provided;
  const value = raw[key] as string;
  if (key === "blockId") {
    assertBlockId(value);
    return { block_id: value };
  }
  if (key === "nodeUuid") {
    assertNonEmpty(value, "node_uuid");
    return { node_uuid: value };
  }
  assertNonEmpty(value, "object_uuid");
  return { object_uuid: value };
}

/** `op=backlinks`：指向对象 / 节点 / 块的已解析双链（目标不可见时返回空分页）。 */
export async function listDocumentBacklinks(
  target: BacklinkTarget,
  paging: DocumentPaging = {},
): Promise<DocumentPage<DocumentBacklink>> {
  const targetField = backlinkTargetField(target);
  const page = pagingBody(paging);
  const data = await postDocuments<Partial<DocumentPage<DocumentBacklink>>>("backlinks", {
    ...targetField,
    ...page,
  });
  return normalizePage(data, page);
}

/**
 * `PATCH op=update_content`：整篇替换 Markdown 正文；指纹未变时后端幂等返回 200。
 * `expectedContentUpdatedAt` 是上次读到或保存返回的 `content_updated_at`，不一致时后端 409 + 5502。
 */
export async function updateDocumentContent(
  objectUuid: string,
  contentMd: string,
  expectedContentUpdatedAt?: string | null,
): Promise<StorageWrittenObject> {
  assertStorageUuid(objectUuid, "object_uuid");
  assertDocumentContent(contentMd);
  return patchDocuments("update_content", {
    object_uuid: objectUuid,
    content_md: contentMd,
    ...expectedField(expectedContentUpdatedAt),
  });
}

/**
 * `PATCH op=rename`：只改标题，不改层级与 UUID；同名冲突 409。也适用于自建目录。
 * `expectedUpdatedAt` 是对象版本 `updated_at`（不是正文版本）。
 */
export async function renameDocument(
  objectUuid: string,
  name: string,
  expectedUpdatedAt?: string | null,
): Promise<StorageWrittenObject> {
  assertStorageUuid(objectUuid, "object_uuid");
  assertDocumentName(name);
  return patchDocuments("rename", {
    object_uuid: objectUuid,
    name,
    ...expectedField(expectedUpdatedAt),
  });
}

/**
 * `PATCH op=reorder`：同级排序，只写 `sort_order`；不接受 `expected_updated_at`。
 * 响应不含 `sort_order`，新顺序要重新拉 `op=tree`。并发下位置已变化时 409。
 */
export async function reorderDocument(
  objectUuid: string,
  anchor: ReorderAnchor,
): Promise<StorageWrittenObject> {
  assertStorageUuid(objectUuid, "object_uuid");
  const field =
    "beforeUuid" in anchor
      ? { key: "before_uuid", value: anchor.beforeUuid }
      : { key: "after_uuid", value: anchor.afterUuid };
  assertStorageUuid(field.value, field.key);
  if (field.value === objectUuid) invalidDocumentsArgument(`${field.key} must differ from object`);
  return patchDocuments("reorder", { object_uuid: objectUuid, [field.key]: field.value });
}

/** `PATCH op=move`：整棵子树移到新父节点；循环或超过 32 层 422，出知识库 403。 */
export async function moveDocument(
  objectUuid: string,
  parentUuid: string,
): Promise<StorageWrittenObject> {
  assertStorageUuid(objectUuid, "object_uuid");
  assertStorageUuid(parentUuid, "parent_uuid");
  return patchDocuments("move", { object_uuid: objectUuid, parent_uuid: parentUuid });
}

/**
 * `POST /storage`（`object_kind=doc`）：在知识库目录或另一篇 `doc` 下创建原生 Markdown 文档。
 * `contentMd` 省略时不发送该字段，由后端按默认 `""` 处理。
 */
export async function createStorageDocument(
  parentUuid: string,
  name: string,
  contentMd?: string,
): Promise<StorageWrittenObject> {
  assertStorageUuid(parentUuid, "parent_uuid");
  assertDocumentName(name);
  const body: Record<string, unknown> = { object_kind: "doc", name, parent_uuid: parentUuid };
  if (contentMd !== undefined) {
    assertDocumentContent(contentMd);
    body.content_md = contentMd;
  }
  return storageJson<StorageWrittenObject>(STORAGE_PREFIX, { method: "POST", body });
}
