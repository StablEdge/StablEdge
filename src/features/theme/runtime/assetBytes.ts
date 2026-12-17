/**
 * 主题资源字节读取：宿主分块（每块 ≤ 8 MB）返回原始字节，这里拼成 `Blob`。
 *
 * 宿主走原始字节响应时前端拿到 `ArrayBuffer`；测试桩或旧路径可能给 `number[]` /
 * 类型化数组，`toArrayBuffer` 一并归一。
 */
import type { ThemeAssetChunk } from "../../../platform/uiThemeCommands";

/** 宿主单次读取上限（与 `commands::ui_theme::asset_chunk` 一致）。 */
export const THEME_ASSET_CHUNK_BYTES = 8 * 1024 * 1024;

export function toArrayBuffer(chunk: ThemeAssetChunk | ArrayBufferView): ArrayBuffer {
  if (chunk instanceof ArrayBuffer) return chunk;
  if (ArrayBuffer.isView(chunk)) {
    const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return view.slice().buffer;
  }
  if (Array.isArray(chunk)) return Uint8Array.from(chunk).buffer;
  throw new TypeError("unsupported theme asset chunk");
}

export type ReadChunk = (offset: number, length: number) => Promise<ThemeAssetChunk>;

/**
 * 按 `bytes` 分块读满一个资源。宿主提前给短块（文件比登记的小）就停，不死循环。
 * `signal` 中止时抛 `AbortError`，换主题时用来丢弃过期的读取。
 */
export async function readAssetBuffers(
  bytes: number,
  read: ReadChunk,
  signal?: AbortSignal,
): Promise<ArrayBuffer[]> {
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < bytes) {
    if (signal?.aborted) throw new DOMException("theme asset read aborted", "AbortError");
    const length = Math.min(THEME_ASSET_CHUNK_BYTES, bytes - offset);
    const part = toArrayBuffer(await read(offset, length));
    if (part.byteLength === 0) break;
    parts.push(part);
    offset += part.byteLength;
    if (part.byteLength < length) break;
  }
  return parts;
}

export async function readAssetBlob(
  bytes: number,
  mime: string,
  read: ReadChunk,
  signal?: AbortSignal,
): Promise<Blob> {
  const parts = await readAssetBuffers(bytes, read, signal);
  return new Blob(parts, { type: mime });
}

/** 字体要整块 `ArrayBuffer`（`FontFace` 不收 Blob）。 */
export async function readAssetArrayBuffer(
  bytes: number,
  read: ReadChunk,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const parts = await readAssetBuffers(bytes, read, signal);
  if (parts.length === 1) return parts[0];
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(new Uint8Array(part), cursor);
    cursor += part.byteLength;
  }
  return out.buffer;
}
