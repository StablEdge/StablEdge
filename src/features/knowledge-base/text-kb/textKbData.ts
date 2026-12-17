/**
 * 文本知识库的数据装配：入口 → 容器目录 → 知识库 → 文档。只组合已有接口，
 * 不持有状态；界面状态在 `useTextKb`。
 */
import {
  createStorageFolder,
  listStorageObjects,
  type StorageObject,
} from "../../../api/storageApi";
import { listDocuments } from "../../../api/storageDocumentsApi";
import type { DocumentIndexStatus } from "../../../api/storageDocumentsTypes";
import { loadSiblingOrder, orderSiblings } from "./textKbOrder";
import {
  TEXT_KB_CONTAINER_NAME,
  TEXT_KB_DOC_KIND,
  TEXT_KB_FILE_KIND,
  TEXT_KB_MAX_DOCUMENT_PAGES,
  TEXT_KB_MAX_STATUS_PAGES,
  TEXT_KB_PAGE_SIZE,
} from "./constants";

async function listAllPages(
  parentUuid: string,
  maxPages: number,
  objectKind?: "folder",
  name?: string,
): Promise<{ items: StorageObject[]; truncated: boolean }> {
  const first = await listStorageObjects(parentUuid, 1, TEXT_KB_PAGE_SIZE, objectKind, name);
  const items = [...first.items];
  const totalPages = Math.ceil(first.total / TEXT_KB_PAGE_SIZE);
  const lastPage = Math.min(totalPages, maxPages);
  for (let page = 2; page <= lastPage; page += 1) {
    const next = await listStorageObjects(parentUuid, page, TEXT_KB_PAGE_SIZE, objectKind, name);
    items.push(...next.items);
  }
  return { items, truncated: totalPages > maxPages };
}

/** 入口下的「文本知识库」容器目录；不存在时返回 null。名称查询是模糊匹配，需精确比对。 */
export async function findTextKbContainer(entryUuid: string): Promise<StorageObject | null> {
  const { items } = await listAllPages(
    entryUuid,
    TEXT_KB_MAX_STATUS_PAGES,
    "folder",
    TEXT_KB_CONTAINER_NAME,
  );
  return items.find((item) => item.is_dir && item.name === TEXT_KB_CONTAINER_NAME) ?? null;
}

/** 新建第一个知识库前按需创建容器目录。 */
export async function ensureTextKbContainer(entryUuid: string): Promise<string> {
  const existing = await findTextKbContainer(entryUuid);
  if (existing) return existing.uuid;
  const created = await createStorageFolder(entryUuid, TEXT_KB_CONTAINER_NAME);
  return created.uuid;
}

/** 知识库按 `op=tree` 的同级顺序排列（含用户拖动后的 `sort_order`）。 */
export async function listKnowledgeBases(containerUuid: string): Promise<StorageObject[]> {
  const [{ items }, order] = await Promise.all([
    listAllPages(containerUuid, TEXT_KB_MAX_DOCUMENT_PAGES, "folder"),
    loadSiblingOrder(containerUuid),
  ]);
  return orderSiblings(items, order);
}

export interface KbDocumentList {
  /** 原生文档与上传文件；第一期不在文档下挂文档，目录忽略（方案 2.4）。 */
  items: StorageObject[];
  truncated: boolean;
}

export function isNativeDocument(object: Pick<StorageObject, "object_kind">): boolean {
  return object.object_kind === TEXT_KB_DOC_KIND;
}

export async function listKbDocuments(kbUuid: string): Promise<KbDocumentList> {
  const [{ items, truncated }, order] = await Promise.all([
    listAllPages(kbUuid, TEXT_KB_MAX_DOCUMENT_PAGES),
    loadSiblingOrder(kbUuid),
  ]);
  const documents = items.filter(
    (item) => item.object_kind === TEXT_KB_DOC_KIND || item.object_kind === TEXT_KB_FILE_KIND,
  );
  return { items: orderSiblings(documents, order), truncated };
}

export interface IndexInfo {
  status: DocumentIndexStatus;
  /** 全文索引被截断：超出部分搜不到（§4.5 `index_truncated`）。 */
  indexTruncated: boolean;
}

/**
 * 索引信息：`objects` 列表不含 `index_status`，改用入口级 `op=list` 按 `object_uuid` 合并
 * （方案 3.1）。找齐目标文档或翻到页数上限即停止。
 */
export async function loadIndexInfo(
  entryUuid: string,
  objectUuids: readonly string[],
): Promise<Map<string, IndexInfo>> {
  const wanted = new Set(objectUuids);
  const info = new Map<string, IndexInfo>();
  for (let page = 1; page <= TEXT_KB_MAX_STATUS_PAGES && info.size < wanted.size; page += 1) {
    const result = await listDocuments(entryUuid, { page, pageSize: TEXT_KB_PAGE_SIZE });
    for (const item of result.items) {
      if (!wanted.has(item.object_uuid)) continue;
      info.set(item.object_uuid, {
        status: item.index_status,
        indexTruncated: item.index_truncated === true,
      });
    }
    if (page * TEXT_KB_PAGE_SIZE >= result.total) break;
  }
  return info;
}

export async function loadIndexStatuses(
  entryUuid: string,
  objectUuids: readonly string[],
): Promise<Map<string, DocumentIndexStatus>> {
  const info = await loadIndexInfo(entryUuid, objectUuids);
  return new Map([...info].map(([uuid, entry]) => [uuid, entry.status]));
}

/** 整库 Markdown：`# 知识库名`，每篇原生文档 `## 文档名` + 正文；上传文件不拼入。 */
export function buildKnowledgeBaseMarkdown(
  kbName: string,
  documents: readonly { name: string; markdown: string }[],
  eol = "\n",
): string {
  const parts = [`# ${kbName}`];
  for (const doc of documents) {
    const body = doc.markdown.replace(/\s+$/, "");
    parts.push(body ? `## ${doc.name}${eol}${eol}${body}` : `## ${doc.name}`);
  }
  return parts.join(eol + eol) + eol;
}
