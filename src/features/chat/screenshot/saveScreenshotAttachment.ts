/**
 * 截图 PNG 落成输入框附件：与粘贴图片同一条落盘命令（`CHAT_ATTACHMENT_SAVE_PASTE`）。
 * 先落盘、拿到路径再放 chip，所以不会出现「没有路径的占位图被发出去」。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { tChat } from "../../../i18n/t";
import type { AttachedFile } from "../../../components/Chat/chatInput";
import { SCREENSHOT_FILE_EXT, SCREENSHOT_I18N, SCREENSHOT_MIME } from "./constants";

/** btoa 一次吃太长的参数会爆栈，按块转。 */
const BASE64_CHUNK = 0x8000;
const PAD_WIDTH = 2;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK));
  }
  return btoa(binary);
}

function pad(value: number): string {
  return String(value).padStart(PAD_WIDTH, "0");
}

/** `<前缀>-YYYYMMDD-HHmmss.png`，本地时间。 */
export function screenshotFileName(at: Date): string {
  const date = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  return `${tChat(SCREENSHOT_I18N.FILE_PREFIX)}-${date}-${time}${SCREENSHOT_FILE_EXT}`;
}

export async function saveScreenshotAttachment(
  bytes: Uint8Array,
  threadId: string | null | undefined,
  at: Date = new Date(),
): Promise<AttachedFile> {
  const name = screenshotFileName(at);
  const res = await invokeCmd(CMD.CHAT_ATTACHMENT_SAVE_PASTE, {
    base64Data: bytesToBase64(bytes),
    fileName: name,
    threadId: threadId || "",
    scopeToken: requireAccountScopeToken(),
  });
  const thumbnailUrl = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: SCREENSHOT_MIME }),
  );
  return { id: res.id, name, path: res.stored_path, size: bytes.byteLength, thumbnailUrl };
}
