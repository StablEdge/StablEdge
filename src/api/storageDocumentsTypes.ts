/**
 * 云端文本知识库（`/storage/documents` 与 `doc` 对象）的类型。
 * 字段逐条对应《Storage API 接口文档》§4.1、§4.5–4.7、§5.1–5.3，不额外添加后端未定义的字段；
 * 文档未写明结构的部分（如 `source_anchor`）只给最宽松的类型，并登记在差异清单里。
 */
import type { StorageObjectCreator, StorageObjectKind, StorageVisibility } from "./storageTypes";

/** §4.5 `index_status`；`none` 表示没有索引行。`skipped` 的对象被后端过滤，不会出现。 */
export type DocumentIndexStatus = "succeeded" | "pending" | "failed" | "unsupported" | "none";
/** 所属知识库入口范围。 */
export type DocumentScope = "company" | "department" | "user";

/** §3.1 标准分页结构；`page` / `page_size` 原样回显请求值。 */
export interface DocumentPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

/** §4.5 `op=list` / `op=search` 的条目（14 个白名单字段）。 */
export interface DocumentItem {
  object_uuid: string;
  name: string;
  /** `doc`（原生文档）或 `file`（上传文件），同为 `.md` 时据此区分。 */
  object_kind: DocumentItemKind;
  parent_uuid: string | null;
  mime_type: string | null;
  updated_at: string;
  index_status: DocumentIndexStatus;
  scope: DocumentScope | null;
  folder_uuid: string | null;
  size_bytes: number;
  char_count: number;
  truncated: boolean;
  /** 全文索引是否被截断（分词后 80 万字节）；为 true 时 `op=search` 可能漏召回。 */
  index_truncated: boolean;
  created_by: StorageObjectCreator;
}

/** §4.5 列表项只会是原生文档或上传文件。 */
export type DocumentItemKind = Extract<StorageObjectKind, "doc" | "file">;

/** `op=search` 的条目额外含 `rank` 与已转义的 `highlight`（HTML 片段，含 `<mark>`）。 */
export interface DocumentSearchItem extends DocumentItem {
  rank: number;
  highlight: string;
}

/** §5.1 `op=list`（不带 `folder_uuid`）的分组；`items` 为按 `updated_at DESC` 的前 5 条。 */
export interface DocumentListGroup {
  scope: DocumentScope;
  folder_uuid: string;
  folder_name: string;
  total: number;
  indexed: number;
  pending: number;
  failed: number;
  unsupported: number;
  items: DocumentItem[];
}

/** §4.6 `node_type` 取值。 */
export type DocumentNodeType =
  | "document"
  | "section"
  | "paragraph"
  | "list_item"
  | "code"
  | "text_chunk";

/** §4.6 文档结构节点（`op=outline` / `op=search_blocks`）。 */
export interface DocumentNode {
  node_uuid: string;
  object_uuid: string;
  object_name: string;
  scope: DocumentScope | null;
  folder_uuid: string | null;
  parent_uuid: string | null;
  node_key: string;
  node_type: DocumentNodeType;
  depth: number;
  position_path: number[];
  title: string | null;
  heading_path: string[];
  logical_path: string;
  block_id: string | null;
  /** 文档只写明是对象，未给出字段（差异清单 X3）。 */
  source_anchor: Record<string, unknown>;
  content_text: string;
}

/** `op=search_blocks` 的条目额外含 `rank`、`highlight`。 */
export interface DocumentBlockHit extends DocumentNode {
  rank: number;
  highlight: string;
}

/** `op=outline`：`total = items.length`，无分页字段。 */
export interface DocumentOutline {
  items: DocumentNode[];
  total: number;
}

/** `op=text_pack` 的跳过原因。 */
export type TextPackSkipReason =
  | "not_visible"
  | "not_indexed"
  | "extract_failed"
  | "unsupported"
  | "too_large";

export interface TextPackItem {
  object_uuid: string;
  name: string;
  scope: DocumentScope | null;
  folder_uuid: string | null;
  char_count: number;
  truncated: boolean;
  /** 对 `doc` 是 Markdown 原文还是去格式文本，文档未写明（方案 B6）。 */
  content_text: string;
}

export interface TextPackResult {
  items: TextPackItem[];
  skipped: { object_uuid: string; reason: TextPackSkipReason }[];
  total_chars: number;
  truncated_by_limit: boolean;
}

/** §4.7 知识库层级树节点。 */
export interface KnowledgeTreeNode {
  object_uuid: string;
  parent_uuid: string | null;
  name: string;
  object_kind: StorageObjectKind;
  is_dir: boolean;
  depth: number;
  mime_type: string | null;
  size_bytes: number;
  index_status: DocumentIndexStatus;
  char_count: number;
  updated_at: string;
  /** 同级排序值，由 `op=reorder` 写入；未调整过的节点为 null（§4.7）。 */
  sort_order: number | null;
  children: KnowledgeTreeNode[];
}

/** `op=tree` 的 `items[]`：一个知识库入口及其子树。 */
export interface KnowledgeTreeRoot {
  folder_uuid: string;
  folder_name: string;
  scope: DocumentScope;
  children: KnowledgeTreeNode[];
}

/** `op=tree`：`total` 为返回节点数；超过上限截断并置 `truncated`，不分页。 */
export interface KnowledgeTree {
  items: KnowledgeTreeRoot[];
  total: number;
  truncated: boolean;
}

/** §5.1 `op=backlinks` 条目（仅已解析的双链）。 */
export interface DocumentBacklink {
  link_uuid: string;
  source_object_uuid: string;
  source_name: string;
  source_node_uuid: string;
  source_node_type: DocumentNodeType;
  source_title: string | null;
  target_text: string;
  target_heading: string | null;
  target_block_id: string | null;
  alias: string | null;
  source_anchor: Record<string, unknown>;
}

/** `backlinks` 的三个目标字段必须恰好提供一个。 */
export type BacklinkTarget = { objectUuid: string } | { nodeUuid: string } | { blockId: string };

/**
 * §4.1 写接口的标准对象响应（`POST /storage`、`PATCH /storage/documents`）。
 * 与列表项不同：**不含** `capabilities`，含 owner / 企业 / 部门字段。
 */
export interface StorageWrittenObject {
  uuid: string;
  owner_type: "company" | "user";
  owner_uuid: string;
  parent_uuid: string | null;
  name: string;
  object_kind: StorageObjectKind;
  is_dir: boolean;
  mime_type: string | null;
  size_bytes: number;
  company_uuid: string | null;
  department_uuid: string | null;
  department_code: string | null;
  created_by_user_uuid: string | null;
  visibility: StorageVisibility;
  created_at: string | null;
  updated_at: string | null;
  /** 正文版本；作 `update_content` 的写入前提。目录与上传文件恒为 null。 */
  content_updated_at: string | null;
  created_by: StorageObjectCreator;
}

export interface DocumentPaging {
  page?: number;
  pageSize?: number;
}
