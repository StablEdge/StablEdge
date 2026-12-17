import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { logger } from "../platform/log";
import { fetchStorage, readEnvelope } from "./storageClient";
import {
  IDEMPOTENCY_KEY_HEADER,
  STORAGE_CHUNK_SIZE as CHUNK_SIZE,
  STORAGE_MAX_FILE_SIZE as MAX_FILE_SIZE,
  STORAGE_MAX_PARTS as MAX_PARTS,
  STORAGE_PREFIX,
  UPLOAD_CANCEL_FIELD,
  UPLOAD_FLAG_TRUE,
  UPLOAD_ID_FIELD,
  UPLOAD_PART_MAX_ATTEMPTS,
  UPLOAD_PART_RETRY_BASE_MS,
  UPLOAD_STATUS_POLL_ATTEMPTS,
  UPLOAD_STATUS_POLL_INTERVAL_MS,
} from "./storageConstants";
import { classifyStorageError, isTransientStorageError, StorageApiError } from "./storageErrors";
import type { StorageUploadResult } from "./storageTypes";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function cancelledError(): StorageApiError {
  return new StorageApiError(0, 0, "upload cancelled", "upload_cancelled");
}

async function uploadForm(
  form: FormData,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<StorageUploadResult> {
  const response = await fetchStorage(`${STORAGE_PREFIX}/upload`, {
    method: "POST",
    body: form,
    multipart: true,
    headers: idempotencyKey ? { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } : undefined,
    signal,
  });
  return readEnvelope<StorageUploadResult>(response);
}

/**
 * 取消续传会话（§5.4）：表单只带 `upload_cancel=true` 与 `upload_id`，携带会话原来的
 * `Idempotency-Key`。取消只是尽力而为：409（已完成 / 正在完成 / 失败 / 过期）与其他失败
 * 都只记日志，不抛给调用方；会话过期后服务端会自行清理分片。
 */
export async function cancelStorageUpload(uploadId: string, idempotencyKey: string): Promise<void> {
  const form = new FormData();
  form.append(UPLOAD_CANCEL_FIELD, UPLOAD_FLAG_TRUE);
  form.append(UPLOAD_ID_FIELD, uploadId);
  try {
    await uploadForm(form, idempotencyKey);
  } catch (error) {
    const kind = classifyStorageError(error);
    logger.warn(`[storage] cancel upload ${uploadId} not applied: ${kind}`);
  }
}

/** 大文件传到一半遇到一次网络抖动不应让整个上传从头再来；4xx 与用户取消不重发。 */
async function uploadFormWithRetry(
  buildForm: () => FormData,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<StorageUploadResult> {
  for (let attempt = 1; ; attempt += 1) {
    if (signal?.aborted) throw cancelledError();
    try {
      return await uploadForm(buildForm(), idempotencyKey, signal);
    } catch (error) {
      if (signal?.aborted) throw cancelledError();
      if (attempt >= UPLOAD_PART_MAX_ATTEMPTS || !isTransientStorageError(error)) throw error;
      logger.warn(`[storage] upload attempt ${attempt} failed, retrying`);
      await sleep(UPLOAD_PART_RETRY_BASE_MS * 2 ** (attempt - 1));
    }
  }
}

async function waitForUploadCompletion(
  uploadId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<StorageUploadResult> {
  for (let attempt = 0; attempt < UPLOAD_STATUS_POLL_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw cancelledError();
    const form = new FormData();
    form.append(UPLOAD_ID_FIELD, uploadId);
    form.append("upload_status", UPLOAD_FLAG_TRUE);
    const result = await uploadForm(form, idempotencyKey, signal);
    if (result.status === "completed") return result;
    await sleep(UPLOAD_STATUS_POLL_INTERVAL_MS);
  }
  throw new StorageApiError(0, 0, "upload finalization timed out", "upload_timeout");
}

async function fileSha256(file: File): Promise<string> {
  const hasher = sha256.create();
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    hasher.update(new Uint8Array(await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer()));
  }
  return bytesToHex(hasher.digest());
}

/**
 * 上传一个文件。每次调用都生成新的 `Idempotency-Key`：被取消的会话仍占用旧键，重新上传必须换键。
 * `signal` 中止时抛出 `reason=upload_cancelled`；续传会话已建立则顺带发送取消（不等待结果）。
 */
export async function uploadStorageFile(
  file: File,
  parentUuid: string,
  onProgress?: (completedParts: number, totalParts: number) => void,
  signal?: AbortSignal,
): Promise<StorageUploadResult> {
  if (file.size === 0) {
    throw new StorageApiError(422, 422, "empty file not allowed", "empty_file");
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new StorageApiError(422, 422, "file exceeds 5 GiB", "file_too_large");
  }

  const totalParts = Math.ceil(file.size / CHUNK_SIZE);
  if (totalParts > MAX_PARTS) {
    throw new StorageApiError(422, 422, "file exceeds 10000 parts", "too_many_parts");
  }
  const fileHash = await fileSha256(file);
  if (signal?.aborted) throw cancelledError();

  if (totalParts === 1) {
    return uploadFormWithRetry(
      () => {
        const form = new FormData();
        form.append("file", file, file.name);
        form.append("file_hash", fileHash);
        form.append("parent_uuid", parentUuid);
        return form;
      },
      crypto.randomUUID(),
      signal,
    );
  }

  const idempotencyKey = crypto.randomUUID();
  const session: { uploadId?: string } = {};
  try {
    return await uploadParts(file, parentUuid, fileHash, totalParts, idempotencyKey, session, {
      onProgress,
      signal,
    });
  } catch (error) {
    if (classifyStorageError(error) === "upload_cancelled" && session.uploadId) {
      void cancelStorageUpload(session.uploadId, idempotencyKey);
    }
    throw error;
  }
}

async function uploadParts(
  file: File,
  parentUuid: string,
  fileHash: string,
  totalParts: number,
  idempotencyKey: string,
  session: { uploadId?: string },
  options: {
    onProgress?: (completedParts: number, totalParts: number) => void;
    signal?: AbortSignal;
  },
): Promise<StorageUploadResult> {
  const { onProgress, signal } = options;
  let uploadId: string | undefined;
  let result: StorageUploadResult = {};
  for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
    const start = (partNumber - 1) * CHUNK_SIZE;
    const chunk = file.slice(start, Math.min(file.size, start + CHUNK_SIZE));
    const chunkHash = bytesToHex(sha256(new Uint8Array(await chunk.arrayBuffer())));
    const sessionId = uploadId;
    result = await uploadFormWithRetry(
      () => {
        const form = new FormData();
        form.append("file", chunk, file.name);
        form.append("file_hash", fileHash);
        form.append("chunk_hash", chunkHash);
        form.append("parent_uuid", parentUuid);
        form.append("part_number", String(partNumber));
        form.append("total_parts", String(totalParts));
        form.append("total_size", String(file.size));
        if (sessionId) form.append(UPLOAD_ID_FIELD, sessionId);
        return form;
      },
      idempotencyKey,
      signal,
    );
    uploadId = result.upload_id ?? uploadId;
    session.uploadId = uploadId;
    onProgress?.(partNumber, totalParts);
    if (result.status === "completed") return result;
  }
  return uploadId ? waitForUploadCompletion(uploadId, idempotencyKey, signal) : result;
}
