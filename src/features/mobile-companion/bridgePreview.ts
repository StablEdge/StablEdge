/**
 * `attachment.preview`（docs/手机随行配对方案.md §6.14）：用户消息里第 `index` 个图片附件的 JPEG 预览，
 * 让手机气泡显示真图。原图由宿主读出（`fs_read_as_data_url`，先 `fs_stat` 守住 ≤10 MB），在 webview
 * 里缩放编码。不用 `fs_read_image_thumbnail`：那里只给长边 ≤512 的小图，手机要 800～1600。
 *
 * 出站单帧上限 64 KiB：base64 超预算就先降质量、再缩边长，返回的 width / height 可能小于 `max`。
 */
import type { MobileAck } from "../../api/mobile";
import { useChatStore } from "../../stores/chatStore";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { findThread, segmentsOf } from "./bridgeView";
import { fileMarkersOf, mimeOf } from "./messageAttachments";

export const PREVIEW_DEFAULT_MAX = 800;
const PREVIEW_MIN = 64;
const PREVIEW_MAX = 1600;
/** base64 正文的上限，给帧信封留余量。 */
export const PREVIEW_MAX_BASE64 = 56 * 1024;
const QUALITIES = [0.8, 0.65, 0.5];
const SHRINK = 0.75;
/** 宿主读原图的上限，沿用旧缩略图命令的 10 MB 口径。 */
export const PREVIEW_SOURCE_MAX_BYTES = 10 * 1024 * 1024;

export type Preview = { mime: "image/jpeg"; data: string; width: number; height: number };

/** 把图片（data URL）缩到长边 ≤ max、编码成 JPEG；超预算时降质量、再缩小。解不开返回 null。 */
export type Encoder = (dataUrl: string, max: number, maxBase64: number) => Promise<Preview | null>;

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("decode failed"));
    image.src = src;
  });

export const encodeJpeg: Encoder = async (dataUrl, max, maxBase64) => {
  let image: HTMLImageElement;
  try {
    image = await loadImage(dataUrl);
  } catch {
    return null;
  }
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  if (!longest) return null;
  let side = Math.min(max, longest);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return null;
  while (side >= PREVIEW_MIN) {
    const scale = side / longest;
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    // JPEG 没有透明：先铺白底，透明 PNG 不会变黑。
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const data = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? "";
      if (data && data.length <= maxBase64) {
        return { mime: "image/jpeg", data, width: canvas.width, height: canvas.height };
      }
    }
    side = Math.floor(side * SHRINK);
  }
  return null;
};

async function readSourceImage(path: string): Promise<string> {
  try {
    const meta = await invokeCmd(CMD.FS_STAT, { path });
    if (!meta.is_file || meta.size > PREVIEW_SOURCE_MAX_BYTES) return "";
    return await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path });
  } catch {
    return "";
  }
}

function clampMax(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : PREVIEW_DEFAULT_MAX;
  return Math.min(PREVIEW_MAX, Math.max(PREVIEW_MIN, n));
}

export async function handlePreview(body: Body, encode: Encoder = encodeJpeg): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  const messageId = str(body.message_id);
  const index = body.index;
  if (!threadId || !messageId || typeof index !== "number" || !Number.isInteger(index)) {
    return fail(ACK.BAD_REQUEST, "missing_id");
  }
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  await useChatStore.getState().ensureThreadHydrated(threadId);
  const segment = segmentsOf(threadId)?.find((item) => item.id === messageId);
  if (!segment || segment.segType !== "user") return fail(ACK.NOT_FOUND, "message not found");
  const file = fileMarkersOf(segment.content)[index];
  if (!file) return fail(ACK.NOT_FOUND, "attachment not found");
  if (!mimeOf(file.name, file.directory).startsWith("image/")) {
    return fail(ACK.BAD_REQUEST, "not an image");
  }
  const dataUrl = await readSourceImage(file.path);
  // 读不到：文件没了、超过 10 MB，或桌面不认的图片格式（如 HEIC）。
  if (!dataUrl) return fail(ACK.NOT_FOUND, "image file is missing or unsupported");
  const preview = await encode(dataUrl, clampMax(body.max), PREVIEW_MAX_BASE64);
  return preview
    ? { ok: true, body: preview }
    : fail(ACK.BAD_REQUEST, "could not decode the image");
}
