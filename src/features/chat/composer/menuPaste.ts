/**
 * 右键菜单「粘贴」：读系统剪贴板拼出一个与 Ctrl+V 等价的粘贴事件，交给同一个粘贴处理函数。
 *
 * 右键菜单拿不到浏览器的 paste 事件，只能走异步剪贴板 API：`readText` 只有文字，资源管理器
 * 里复制的文件会变成一串路径、截图直接丢失、应用内复制的 chip / 代码引用退化成纯文本。
 * 这里把能读到的内容都放进一个 DataTransfer：
 * - 文件列表：WebView 读不到，问 Host（与 Ctrl+V 同一条命令）；有文件时放一个空占位文件，
 *   让粘贴处理函数照常看到 `Files` 类型并按路径落成附件；
 * - 图片：`navigator.clipboard.read()` 里模型图片通道接受的位图（svg 不算）；
 * - 本应用写的自定义格式：异步剪贴板 API 读不到，复制时在 window 上旁路记下一份，
 *   系统剪贴板的纯文本仍与当时一致才还原（说明期间没有别处复制过）。
 */
import type { PasteEventLike } from "./composerPaste";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { imageExtOfMediaType } from "../../../components/Chat/modelImageMedia";

const PLAIN_MIME = "text/plain";
/** 浏览器自带的通用格式不需要旁路记录，系统剪贴板本身就能读到。 */
const STANDARD_MIMES: ReadonlySet<string> = new Set([PLAIN_MIME, "text/html", "text/uri-list"]);
const FILES_TYPE = "Files";
const PASTED_IMAGE_BASENAME = "pasted-image";
const HOST_FILES_PLACEHOLDER_NAME = "clipboard-files";

interface AppClipboardCopy {
  plain: string;
  data: Record<string, string>;
}

let lastAppCopy: AppClipboardCopy | null = null;
let mirrorInstalled = false;

/** 冒泡到 window 时各处 copy 处理已经写完自定义格式，这里只读不改。 */
function mirrorAppCopy(event: ClipboardEvent): void {
  const data = event.clipboardData;
  if (!data) return;
  const custom: Record<string, string> = {};
  for (const type of Array.from(data.types)) {
    if (type === FILES_TYPE || STANDARD_MIMES.has(type)) continue;
    const value = data.getData(type);
    if (value) custom[type] = value;
  }
  lastAppCopy = Object.keys(custom).length
    ? { plain: data.getData(PLAIN_MIME), data: custom }
    : null;
}

/** 幂等：多个输入框挂载时只装一次。 */
export function installAppClipboardMirror(): void {
  if (mirrorInstalled || typeof window === "undefined") return;
  mirrorInstalled = true;
  window.addEventListener("copy", mirrorAppCopy);
  window.addEventListener("cut", mirrorAppCopy);
}

export function resetAppClipboardMirrorForTest(): void {
  if (typeof window !== "undefined") {
    window.removeEventListener("copy", mirrorAppCopy);
    window.removeEventListener("cut", mirrorAppCopy);
  }
  mirrorInstalled = false;
  lastAppCopy = null;
}

async function readPlainText(): Promise<string> {
  try {
    return (await navigator.clipboard?.readText?.()) ?? "";
  } catch {
    return "";
  }
}

async function readImageFiles(): Promise<File[]> {
  if (!navigator.clipboard?.read) return [];
  try {
    const files: File[] = [];
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        const ext = imageExtOfMediaType(type);
        if (!ext) continue;
        const blob = await item.getType(type);
        files.push(new File([blob], `${PASTED_IMAGE_BASENAME}.${ext}`, { type }));
      }
    }
    return files;
  } catch {
    return [];
  }
}

async function hasHostFiles(): Promise<boolean> {
  try {
    const paths = await invokeCmd(CMD.FS_CLIPBOARD_FILE_PATHS);
    return paths.length > 0;
  } catch {
    return false;
  }
}

/** 读系统剪贴板，拼成交给粘贴处理函数的事件；`preventDefault` 无事可做。 */
export async function readClipboardAsPasteEvent(): Promise<PasteEventLike> {
  const [text, images, hostFiles] = await Promise.all([
    readPlainText(),
    readImageFiles(),
    hasHostFiles(),
  ]);
  const data = new DataTransfer();
  if (text) data.setData(PLAIN_MIME, text);
  if (lastAppCopy && lastAppCopy.plain === text) {
    for (const [type, value] of Object.entries(lastAppCopy.data)) data.setData(type, value);
  }
  for (const image of images) data.items.add(image);
  if (hostFiles && images.length === 0) data.items.add(new File([], HOST_FILES_PLACEHOLDER_NAME));
  return { clipboardData: data, preventDefault: () => undefined };
}
