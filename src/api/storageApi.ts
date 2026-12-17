/**
 * Storage 网盘对外门面：保持既有导出不变，实现拆在
 * storageTypes / storageClient / storageUpload / storageErrors。
 */
import { fetchStorage, readEnvelope, storageJson } from "./storageClient";
import { HTTP_UNPROCESSABLE, STORAGE_MAX_PAGE_SIZE, STORAGE_PREFIX } from "./storageConstants";
import { StorageApiError } from "./storageErrors";
import type {
  StorageFolderEntry,
  StorageObject,
  StorageObjectPage,
  StorageVisibility,
  StorageVisibilityUpdate,
} from "./storageTypes";

export { StorageApiError, type StorageErrorReason } from "./storageErrors";
export { fetchStorage, readEnvelope, storageJson } from "./storageClient";
export { cancelStorageUpload, uploadStorageFile } from "./storageUpload";
export type {
  StorageCapabilities,
  StorageFolderCode,
  StorageFolderEntry,
  StorageObject,
  StorageObjectCreator,
  StorageObjectKind,
  StorageObjectPage,
  StorageUploadResult,
  StorageVisibility,
  StorageVisibilityUpdate,
} from "./storageTypes";

export async function listStorageFolders(): Promise<StorageFolderEntry[]> {
  const data = await storageJson<{ items: StorageFolderEntry[]; total: number }>(
    `${STORAGE_PREFIX}/folders`,
  );
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * `objectKind` 只接受后端 §6.2 支持的 `file` / `folder`；省略时返回全部种类。
 * `name` 是 §5.5 的名称模糊匹配（ILIKE），精确匹配需调用方再过滤。
 */
export async function listStorageObjects(
  parentUuid: string,
  page = 1,
  pageSize = STORAGE_MAX_PAGE_SIZE,
  objectKind?: "file" | "folder",
  name?: string,
): Promise<StorageObjectPage> {
  const query = new URLSearchParams({
    parent_uuid: parentUuid,
    page: String(page),
    page_size: String(pageSize),
  });
  if (objectKind) query.set("object_kind", objectKind);
  if (name) query.set("name", name);
  const data = await storageJson<Partial<StorageObjectPage>>(
    `${STORAGE_PREFIX}/objects?${query.toString()}`,
  );
  return {
    items: Array.isArray(data.items) ? data.items : [],
    total: typeof data.total === "number" ? data.total : 0,
    page: typeof data.page === "number" ? data.page : page,
    page_size: typeof data.page_size === "number" ? data.page_size : pageSize,
  };
}

export function createStorageFolder(parentUuid: string, name: string): Promise<StorageObject> {
  return storageJson<StorageObject>(STORAGE_PREFIX, {
    method: "POST",
    body: { object_kind: "folder", name, parent_uuid: parentUuid },
  });
}

export function setStorageObjectVisibility(
  objectUuid: string,
  visibility: StorageVisibility,
): Promise<StorageVisibilityUpdate> {
  return storageJson<StorageVisibilityUpdate>(
    `${STORAGE_PREFIX}/${encodeURIComponent(objectUuid)}/visibility`,
    {
      method: "PATCH",
      body: { visibility },
    },
  );
}

/** 获取文件的 inline 二进制内容，供客户端预览。 */
export async function getStorageObjectContent(objectUuid: string): Promise<Blob> {
  const query = new URLSearchParams({
    object_uuid: objectUuid,
    disposition: "inline",
  });
  const response = await fetchStorage(`${STORAGE_PREFIX}?${query.toString()}`);
  if (!response.ok) {
    await readEnvelope<never>(response);
    throw new StorageApiError(-response.status, response.status, `HTTP ${response.status}`);
  }
  return response.blob();
}

/**
 * 替换已有文件的内容（Storage API §5.12）。只作用于 `object_kind=file`，文件名由服务端决定；
 * 扩展名不一致返回 422，`doc` 请改用 `/storage/documents` 的 `update_content`。
 */
export async function replaceStorageFile(objectUuid: string, file: File): Promise<StorageObject> {
  if (file.size === 0) {
    throw new StorageApiError(HTTP_UNPROCESSABLE, HTTP_UNPROCESSABLE, "empty file", "empty_file");
  }
  const form = new FormData();
  form.append("file", file, file.name);
  const response = await fetchStorage(`${STORAGE_PREFIX}/${encodeURIComponent(objectUuid)}`, {
    method: "PATCH",
    body: form,
    multipart: true,
  });
  return readEnvelope<StorageObject>(response);
}

export async function deleteStorageFile(objectUuid: string): Promise<void> {
  const query = new URLSearchParams({ object_uuid: objectUuid });
  await storageJson<unknown>(`${STORAGE_PREFIX}/object?${query.toString()}`, {
    method: "DELETE",
  });
}
