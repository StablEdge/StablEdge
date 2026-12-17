/**
 * 知识库文档的正文读取与元数据查询。
 *
 * - 正文：《Storage API 接口文档》§5.15 写明 `object_kind=doc` 在 `representation=original` 下
 *   从 `storage_document_contents` 读出并按 `text/markdown` 流式返回，不走签名 URL。
 *   差异清单 X1 记为「待真实后端验证」（2026-10-26），在此之前不做额外兼容猜测。
 * - 元数据：§5.11 `GET /storage/{object_uuid}`，用于 B1 到位前的 `updated_at` 冲突比对（方案 3.3）。
 */
import { fetchStorage, readEnvelope, storageJson } from "./storageClient";
import { STORAGE_PREFIX } from "./storageConstants";
import { assertStorageUuid } from "./storageDocumentsValidation";
import type { StorageObject } from "./storageTypes";

const CONTENT_DISPOSITION_INLINE = "inline";
const CONTENT_REPRESENTATION_ORIGINAL = "original";

/** §5.11 返回列表项字段加 `path` / `depth`；这两个内部字段不在前端使用，只保留类型位置。 */
export interface StorageObjectDetail extends StorageObject {
  path?: string;
  depth?: number;
}

/** 读取 `doc` 的 Markdown 原文。非 2xx 时按统一错误信封抛出 `StorageApiError`。 */
export async function getDocumentMarkdown(objectUuid: string): Promise<string> {
  assertStorageUuid(objectUuid, "object_uuid");
  const query = new URLSearchParams({
    object_uuid: objectUuid,
    disposition: CONTENT_DISPOSITION_INLINE,
    representation: CONTENT_REPRESENTATION_ORIGINAL,
  });
  const response = await fetchStorage(`${STORAGE_PREFIX}?${query.toString()}`);
  if (!response.ok) await readEnvelope<never>(response);
  return response.text();
}

/** 获取单个对象的最新元数据（含 `updated_at` 与 `capabilities`）。 */
export async function getStorageObjectDetail(objectUuid: string): Promise<StorageObjectDetail> {
  assertStorageUuid(objectUuid, "object_uuid");
  return storageJson<StorageObjectDetail>(`${STORAGE_PREFIX}/${encodeURIComponent(objectUuid)}`);
}
