/**
 * 云盘文件下载（docs/手机随行配对方案.md §6.18）：`file.download.begin {object_uuid}` / `chunk` / `end`。
 *
 * 云端内容只有前端拿得到（登录态在前端），所以宿主把带 `object_uuid` 的 begin 和 `kd-` 开头的
 * download_id 转给前端，这里取 Blob、算 sha256、按块回给手机。块大小、上限、作废时间与产物下载
 * （`src-tauri/src/mobile/download.rs`）一致，手机按同一套流程取。
 */
import type { MobileAck } from "../../api/mobile";
import { getStorageObjectContent } from "../../api/storageApi";
import { getStorageObjectDetail } from "../../api/storageDocumentContent";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { kbFailure, kbSignedIn, KB_SIGNED_OUT } from "./bridgeKbErrors";

/** 与 download.rs 的 CHUNK_BYTES 相同：base64 后约 60 KiB，帧在 64 KiB 出站上限内。 */
export const KB_CHUNK_BYTES = 45 * 1024;
export const KB_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_PENDING_BYTES = 64 * 1024 * 1024;
const STALE_MS = 10 * 60 * 1000;
/** 宿主据此把 chunk / end 转给前端。 */
export const KB_DOWNLOAD_PREFIX = "kd-";

type Download = { deviceId: string; data: Uint8Array; touched: number };
const downloads = new Map<string, Download>();

function sweep(now: number): void {
  for (const [id, item] of downloads) if (now - item.touched > STALE_MS) downloads.delete(id);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const tooLarge = () => fail("too_large", "file is larger than 20 MB");

async function begin(deviceId: string, objectUuid: string): Promise<MobileAck> {
  if (!kbSignedIn()) return KB_SIGNED_OUT();
  const now = Date.now();
  sweep(now);
  try {
    const detail = await getStorageObjectDetail(objectUuid);
    if (detail.is_dir) return fail(ACK.BAD_REQUEST, "folders cannot be downloaded");
    if (detail.size_bytes > KB_MAX_DOWNLOAD_BYTES) return tooLarge();
    const pending = [...downloads.values()].reduce((sum, item) => sum + item.data.length, 0);
    if (pending + detail.size_bytes > MAX_PENDING_BYTES) {
      return fail(ACK.BUSY, "too many downloads in flight");
    }
    const data = new Uint8Array(await (await getStorageObjectContent(objectUuid)).arrayBuffer());
    if (data.length > KB_MAX_DOWNLOAD_BYTES) return tooLarge();
    const downloadId = `${KB_DOWNLOAD_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
    downloads.set(downloadId, { deviceId, data, touched: now });
    return {
      ok: true,
      body: {
        download_id: downloadId,
        name: detail.name,
        mime: detail.mime_type || "application/octet-stream",
        size: data.length,
        chunk_size: KB_CHUNK_BYTES,
        chunks: Math.ceil(data.length / KB_CHUNK_BYTES),
        sha256: await sha256Hex(data),
      },
    };
  } catch (error) {
    return kbFailure(error);
  }
}

function owned(deviceId: string, downloadId: string): Download | null {
  const item = downloads.get(downloadId);
  return item && item.deviceId === deviceId ? item : null;
}

function chunk(deviceId: string, body: Body): MobileAck {
  const item = owned(deviceId, str(body.download_id));
  if (!item) return fail(ACK.NOT_FOUND, "unknown download");
  const seq = body.seq;
  const chunks = Math.ceil(item.data.length / KB_CHUNK_BYTES);
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0 || seq >= Math.max(chunks, 1)) {
    return fail(ACK.BAD_REQUEST, "seq out of range");
  }
  item.touched = Date.now();
  const start = seq * KB_CHUNK_BYTES;
  return {
    ok: true,
    body: { seq, data: toBase64(item.data.subarray(start, start + KB_CHUNK_BYTES)) },
  };
}

/** 宿主转来的云盘下载帧。 */
export function handleKbDownload(deviceId: string, type: string, body: Body): Promise<MobileAck> {
  if (type === "file.download.begin") {
    const objectUuid = str(body.object_uuid);
    if (!objectUuid) return Promise.resolve(fail(ACK.BAD_REQUEST, "object_uuid is required"));
    return begin(deviceId, objectUuid);
  }
  if (type === "file.download.chunk") return Promise.resolve(chunk(deviceId, body));
  const downloadId = str(body.download_id);
  if (!owned(deviceId, downloadId)) return Promise.resolve(fail(ACK.NOT_FOUND, "unknown download"));
  downloads.delete(downloadId);
  return Promise.resolve({ ok: true });
}

export function resetKbDownloadsForTest(): void {
  downloads.clear();
}
