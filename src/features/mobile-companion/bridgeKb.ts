/**
 * 知识库只读请求（docs/手机随行配对方案.md §6.18）：手机没有云端登录态，经桌面转发。
 * 云盘：`kb.entries` / `kb.list`；文本知识库：`kb.textkb` / `kb.docs` / `kb.doc` / `kb.search`。
 * 只组合桌面知识库页面已有的接口与 `textKbData` 的装配逻辑，不写云端。
 */
import type { MobileAck } from "../../api/mobile";
import {
  listStorageFolders,
  listStorageObjects,
  storageJson,
  type StorageObject,
} from "../../api/storageApi";
import { STORAGE_PREFIX } from "../../api/storageConstants";
import { getDocumentMarkdown, getStorageObjectDetail } from "../../api/storageDocumentContent";
import { searchDocumentBlocks, searchDocuments } from "../../api/storageDocumentsApi";
import {
  TEXT_KB_BLOCK_NODE_TYPES,
  TEXT_KB_PATH_SEPARATOR,
  TEXT_KB_SEARCH_PAGE_SIZE,
} from "../knowledge-base/text-kb/constants";
import {
  findTextKbContainer,
  listKbDocuments,
  listKnowledgeBases,
  loadIndexStatuses,
} from "../knowledge-base/text-kb/textKbData";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { kbFailure, kbSignedIn, KB_SIGNED_OUT } from "./bridgeKbErrors";
import { entryCounts, entryTree, kbDocCounts } from "./bridgeKbTree";
import { clip } from "./snapshot";

export const KB_TYPES: ReadonlySet<string> = new Set([
  "kb.entries",
  "kb.list",
  "kb.textkb",
  "kb.docs",
  "kb.doc",
  "kb.search",
  "kb.find",
]);

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
/** kb.doc 每页正文的 UTF-8 字节上限（JSON 转义后），帧在 64 KiB 出站上限内。 */
export const DOC_PAGE_BYTES = 48 * 1024;
const SNIPPET_CHARS = 200;
/** 搜索用的「文档 → 所属知识库」索引缓存，免得每次搜索都把整棵树重新列一遍。 */
const INDEX_TTL_MS = 60 * 1000;

function paging(body: Body): { page: number; pageSize: number } | null {
  const page = body.page ?? 1;
  const size = body.page_size ?? DEFAULT_PAGE_SIZE;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1) return null;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    return null;
  }
  return { page, pageSize: size };
}

/** 写操作（§6.18）回执里的 object 也用这个形状；写接口不带 capabilities 时两个开关为 false。 */
export function listItem(
  object: Omit<StorageObject, "capabilities" | "visibility"> & {
    capabilities?: StorageObject["capabilities"];
  },
) {
  return {
    uuid: object.uuid,
    name: object.name,
    object_kind: object.object_kind,
    is_dir: object.is_dir,
    size_bytes: object.size_bytes,
    mime_type: object.mime_type ?? null,
    updated_at: object.updated_at ?? null,
    created_by_name: object.created_by?.display_name ?? null,
    can_write: object.capabilities?.can_update === true,
    can_delete: object.capabilities?.can_delete === true,
  };
}

type Counts = { items: number | null; kbs: number | null; truncated: boolean };

/** 单个入口查不到（无权限等）时数目为 null，不影响其他入口。 */
async function countsOf(entry: string): Promise<Counts> {
  try {
    const tree = await entryTree(entry);
    return { ...entryCounts(tree), truncated: tree.truncated };
  } catch {
    return { items: null, kbs: null, truncated: false };
  }
}

async function entries(): Promise<MobileAck> {
  const folders = await listStorageFolders();
  const sorted = [...folders].sort((a, b) => a.sort_order - b.sort_order);
  const counts = await Promise.all(sorted.map((item) => countsOf(item.uuid)));
  return {
    ok: true,
    body: {
      entries: sorted.map((item, i) => ({
        uuid: item.uuid,
        name: item.name,
        folder_code: item.folder_code,
        folder_scope: item.folder_scope,
        item_count: counts[i].items,
        textkb_count: counts[i].kbs,
        count_truncated: counts[i].truncated,
      })),
    },
  };
}

async function list(body: Body): Promise<MobileAck> {
  const parent = str(body.parent_uuid);
  const page = paging(body);
  if (!parent || !page) return fail(ACK.BAD_REQUEST);
  const result = await listStorageObjects(parent, page.page, page.pageSize);
  return { ok: true, body: { items: result.items.map(listItem), total: result.total } };
}

async function textKb(body: Body): Promise<MobileAck> {
  const entry = str(body.entry_uuid);
  if (!entry) return fail(ACK.BAD_REQUEST);
  const container = await findTextKbContainer(entry);
  if (!container) return { ok: true, body: { container_uuid: null, kbs: [] } };
  const [kbs, counts] = await Promise.all([
    listKnowledgeBases(container.uuid),
    entryTree(entry)
      .then(kbDocCounts)
      .catch(() => new Map<string, number>()),
  ]);
  return {
    ok: true,
    body: {
      container_uuid: container.uuid,
      // 文件与文档数（任意深度，空目录不算）；树里没有这个库时为 null。
      kbs: kbs.map((kb) => ({
        uuid: kb.uuid,
        name: kb.name,
        doc_count: counts.get(kb.uuid) ?? null,
      })),
    },
  };
}

async function docs(body: Body): Promise<MobileAck> {
  const kb = str(body.kb_uuid);
  const page = paging(body);
  if (!kb || !page) return fail(ACK.BAD_REQUEST);
  const { items } = await listKbDocuments(kb);
  const slice = items.slice((page.page - 1) * page.pageSize, page.page * page.pageSize);
  // 索引状态只能按入口查（textKbData.loadIndexStatuses）；手机不给入口时为 null。
  const entry = str(body.entry_uuid);
  const statuses = entry
    ? await loadIndexStatuses(
        entry,
        slice.map((doc) => doc.uuid),
      )
    : new Map<string, string>();
  return {
    ok: true,
    body: {
      items: slice.map((doc) => ({
        uuid: doc.uuid,
        name: doc.name,
        object_kind: doc.object_kind,
        size_bytes: doc.size_bytes,
        updated_at: doc.updated_at ?? null,
        index_status: statuses.get(doc.uuid) ?? null,
        can_write: doc.capabilities?.can_update === true,
        can_delete: doc.capabilities?.can_delete === true,
      })),
      total: items.length,
    },
  };
}

const utf8 = new TextEncoder();

/** 从 offset 起切一页正文：JSON 转义后不超过 DOC_PAGE_BYTES，不切开代理对。 */
export function docPage(markdown: string, offset: number): { text: string; next: number | null } {
  let end = Math.min(markdown.length, offset + DOC_PAGE_BYTES / 3);
  for (;;) {
    if (end < markdown.length && /[\uDC00-\uDFFF]/.test(markdown[end] ?? "")) end -= 1;
    const text = markdown.slice(offset, end);
    if (end <= offset + 1 || utf8.encode(JSON.stringify(text)).length <= DOC_PAGE_BYTES) {
      return { text, next: end < markdown.length ? end : null };
    }
    end = offset + Math.floor((end - offset) * 0.8);
  }
}

async function doc(body: Body): Promise<MobileAck> {
  const objectUuid = str(body.object_uuid);
  const offset = body.offset ?? 0;
  if (!objectUuid || typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    return fail(ACK.BAD_REQUEST);
  }
  const detail = await getStorageObjectDetail(objectUuid);
  if (detail.object_kind !== "doc") return fail(ACK.BAD_REQUEST, "not a text document");
  const markdown = await getDocumentMarkdown(objectUuid);
  if (offset > markdown.length) return fail(ACK.BAD_REQUEST, "offset out of range");
  const page = docPage(markdown, offset);
  return {
    ok: true,
    body: {
      name: detail.name,
      updated_at: detail.updated_at ?? null,
      can_write: detail.capabilities?.can_update === true,
      markdown: page.text,
      offset,
      next_offset: page.next,
      total_chars: markdown.length,
    },
  };
}

type Owner = { kb: StorageObject; doc: StorageObject };
const indexCache = new Map<string, { at: number; index: Map<string, Owner> }>();

/** 入口下文本知识库里所有文档 → 所属知识库（同 useTextKbSearch 的 buildIndex）。 */
async function docIndex(entry: string): Promise<Map<string, Owner>> {
  const cached = indexCache.get(entry);
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.index;
  const index = new Map<string, Owner>();
  const container = await findTextKbContainer(entry);
  if (container) {
    const kbs = await listKnowledgeBases(container.uuid);
    const lists = await Promise.all(kbs.map((kb) => listKbDocuments(kb.uuid)));
    kbs.forEach((kb, i) => lists[i].items.forEach((d) => index.set(d.uuid, { kb, doc: d })));
  }
  indexCache.set(entry, { at: Date.now(), index });
  return index;
}

async function allDocIndex(): Promise<Map<string, Owner>> {
  const folders = await listStorageFolders();
  const parts = await Promise.all(folders.map((f) => docIndex(f.uuid).catch(() => new Map())));
  return new Map(parts.flatMap((part) => [...part]));
}

/** kb.find：云盘按文件名搜（Storage API §5.7），只返回文件；不给 parent 就在全部可见范围里搜。 */
async function find(body: Body): Promise<MobileAck> {
  const query = str(body.query).trim();
  const parent = str(body.parent_uuid);
  const page = paging(body);
  if (!query || !page) return fail(ACK.BAD_REQUEST);
  const params = new URLSearchParams({
    name: query,
    page: String(page.page),
    page_size: String(page.pageSize),
  });
  if (parent) params.set("parent_uuid", parent);
  const data = await storageJson<Partial<{ items: StorageObject[]; total: number }>>(
    `${STORAGE_PREFIX}/search?${params.toString()}`,
  );
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    ok: true,
    body: {
      items: items.map(listItem),
      total: typeof data.total === "number" ? data.total : items.length,
    },
  };
}

/** 后端的 highlight 是转义过的 HTML 片段（含 `<mark>`），手机只要纯文本。 */
export function plainSnippet(html: string): string {
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return clip(text, SNIPPET_CHARS);
}

async function search(body: Body): Promise<MobileAck> {
  const query = str(body.query).trim();
  const entry = str(body.entry_uuid);
  const scope = str(body.kb_uuid);
  const page = body.page ?? 1;
  if (!query || typeof page !== "number" || !Number.isInteger(page) || page < 1) {
    return fail(ACK.BAD_REQUEST);
  }
  // 不给入口就查全部可见入口（手机最上方的搜索框）。
  const index = entry ? await docIndex(entry) : await allDocIndex();
  const owned = (uuid: string) => {
    const owner = index.get(uuid);
    return owner && (!scope || owner.kb.uuid === scope) ? owner : null;
  };
  const options = { folderUuid: entry || undefined, page, pageSize: TEXT_KB_SEARCH_PAGE_SIZE };
  const [docHits, blockHits] = await Promise.all([
    searchDocuments(query, options),
    searchDocumentBlocks(query, { ...options, nodeTypes: [...TEXT_KB_BLOCK_NODE_TYPES] }),
  ]);
  const hit = (owner: Owner, path: string, highlight: string) => ({
    object_uuid: owner.doc.uuid,
    doc_name: owner.doc.name,
    kb_uuid: owner.kb.uuid,
    kb_name: owner.kb.name,
    path,
    snippet: plainSnippet(highlight),
  });
  const items = [
    ...docHits.items.flatMap((item) => {
      const owner = owned(item.object_uuid);
      return owner ? [hit(owner, "", item.highlight)] : [];
    }),
    ...blockHits.items.flatMap((item) => {
      const owner = owned(item.object_uuid);
      return owner
        ? [hit(owner, item.heading_path.join(TEXT_KB_PATH_SEPARATOR), item.highlight)]
        : [];
    }),
  ];
  const reached = page * TEXT_KB_SEARCH_PAGE_SIZE;
  return {
    ok: true,
    body: { items, has_more: reached < docHits.total || reached < blockHits.total },
  };
}

const HANDLERS: Record<string, (body: Body) => Promise<MobileAck>> = {
  "kb.entries": entries,
  "kb.list": list,
  "kb.textkb": textKb,
  "kb.docs": docs,
  "kb.doc": doc,
  "kb.search": search,
  "kb.find": find,
};

export async function handleKb(type: string, body: Body): Promise<MobileAck> {
  const handler = HANDLERS[type];
  if (!handler) return fail(ACK.BAD_REQUEST, "unsupported");
  if (!kbSignedIn()) return KB_SIGNED_OUT();
  try {
    return await handler(body);
  } catch (error) {
    return kbFailure(error);
  }
}

/** 写操作之后作废搜索用的「文档 → 知识库」索引。 */
export function invalidateKbIndex(): void {
  indexCache.clear();
}

export const resetKbForTest = invalidateKbIndex;
