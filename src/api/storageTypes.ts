/** Storage 网盘领域类型；字段以《Storage API 接口文档》§4 为准。 */

export type StorageFolderCode = "company_knowledge" | "department_knowledge" | "personal_knowledge";
export type StorageVisibility = "public" | "private";

export interface StorageCapabilities {
  can_view: boolean;
  can_upload: boolean;
  can_create_folder: boolean;
  can_update: boolean;
  can_delete: boolean;
  can_set_visibility: boolean;
  read_only: boolean;
}

export interface StorageFolderEntry {
  uuid: string;
  name: string;
  folder_code: StorageFolderCode;
  folder_scope: string;
  parent_uuid: string | null;
  /** §5.6 入口行排序值（后端恒为整数）；与知识库树节点的可空 `sort_order` 无关。 */
  sort_order: number;
  capabilities: StorageCapabilities;
}

export type StorageObjectKind = "file" | "folder" | "doc";

export interface StorageObjectCreator {
  user_uuid: string | null;
  display_name: string;
}

export interface StorageObject {
  uuid: string;
  name: string;
  /** `doc` 是知识库原生 Markdown 文档（Storage API §5.3），与上传的 `file` 共用同一列表。 */
  object_kind: StorageObjectKind;
  parent_uuid: string | null;
  is_dir: boolean;
  size_bytes: number;
  mime_type?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  /**
   * 原生文档正文版本（§4.1），只在正文变化时推进；目录与上传文件恒为 null。
   * `GET /storage/{uuid}` 与写接口返回；列表项（§4.4）不含，所以是可选字段。
   */
  content_updated_at?: string | null;
  /** 兼容字段；新界面优先展示 created_by 快照。 */
  created_by_user_uuid?: string | null;
  created_by?: StorageObjectCreator | null;
  visibility: StorageVisibility;
  capabilities: StorageCapabilities;
}

export interface StorageVisibilityUpdate {
  uuid: string;
  visibility: StorageVisibility;
  updated_at?: string | null;
}

export interface StorageObjectPage {
  items: StorageObject[];
  total: number;
  page: number;
  page_size: number;
}

export interface StorageUploadResult {
  status?: "uploading" | "finalizing" | "failed" | "completed" | "cancelled";
  upload_id?: string;
  object?: StorageObject;
  deduplicated?: boolean;
  completed_parts?: number[];
  received_bytes?: number;
  total_parts?: number;
  total_size?: number;
}
