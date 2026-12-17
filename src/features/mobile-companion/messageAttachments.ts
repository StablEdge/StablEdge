/**
 * 用户消息里的附件（docs/手机随行配对方案.md §6.2 `conversation.messages`）：桌面把附件以
 * `<file:id|name|path>` 标记写在正文里。推给手机时把标记从正文里摘掉（不外发本机路径），
 * 换成 `attachments: [{id, name, mime, size}]`，正文里原位留 `<file:{下标}>` 占位符（§6.14）。
 */
import { chartTextForSurface } from "../chat/chart/chartFallbackText";

export type MobileAttachment = { id: string; name: string; mime: string; size: number | null };

/** 正文里的一个附件标记（桌面格式 `<file:id|name|path|kind?>`）。 */
export type FileMarker = {
  id: string;
  name: string;
  path: string;
  directory: boolean;
  marker: string;
};

const FILE_MARKER_RE = /<file:([^|>]+)\|([^|>]+)\|([^>|]*)(?:\|([^>]+))?>/g;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  mov: "video/quicktime",
};

/** 存放路径 → 字节数。只有手机传来的文件知道大小（宿主收文件时量过），进程内有效。 */
const knownSizes = new Map<string, number>();
const KNOWN_SIZES_LIMIT = 500;

export function rememberAttachmentSize(path: string, size: number): void {
  knownSizes.set(path, size);
  if (knownSizes.size > KNOWN_SIZES_LIMIT) {
    const oldest = knownSizes.keys().next().value;
    if (oldest !== undefined) knownSizes.delete(oldest);
  }
}

/** 宿主投影用：目前知道大小的附件（只读视图）。 */
export function knownAttachmentSizes(): ReadonlyMap<string, number> {
  return knownSizes;
}

export function mimeOf(name: string, directory = false): string {
  if (directory) return "inode/directory";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** 正文里的附件标记，按出现顺序（下标即 `attachments` 的下标）。 */
export function fileMarkersOf(content: string): FileMarker[] {
  return [...content.matchAll(FILE_MARKER_RE)].map((m) => ({
    id: m[1],
    name: m[2],
    path: m[3],
    directory: m[4] === "directory",
    marker: m[0],
  }));
}

/** 手机写在正文里的附件占位符 `<file:{id}>`（没有 `|`，不会和桌面标记混淆）。 */
const PLACEHOLDER_RE = /<file:([^|<>\s]+)>/g;

/**
 * 把占位符原地换成桌面标记：`known` 里有的换掉（同一个只用一次），不认识的删掉。
 * `leading` 中正文没写占位符的，由调用方放到开头（旧版手机的行为）。
 */
export function placeFiles(
  text: string,
  known: ReadonlyMap<string, string>,
  leading: readonly string[] = [],
): string {
  const used = new Set<string>();
  const body = text.replace(PLACEHOLDER_RE, (_match, id: string) => {
    const marker = known.get(id);
    if (!marker || used.has(marker)) return "";
    used.add(marker);
    return marker;
  });
  const head = leading.filter((marker) => !used.has(marker)).join(" ");
  const rest = body.trim();
  return head && rest ? `${head}\n${rest}` : head || rest;
}

/** 引用的对话（`<conversation:["标题","thread-id"]>`，侧栏「引用到新对话」或拖进输入框）。 */
export type MobileQuote = { conversation_id: string; title: string };

const QUOTE_MARKER_RE = /<conversation:(\[[^<>]*\])>/g;

function parseQuote(json: string): MobileQuote | null {
  try {
    const [title, id] = JSON.parse(json) as unknown[];
    return typeof id === "string" && id
      ? { conversation_id: id, title: typeof title === "string" ? title : id }
      : null;
  } catch {
    return null;
  }
}

/** 把正文里的附件与对话引用标记摘出来；都没有时原样返回正文。 */
export function splitAttachments(content: string): {
  text: string;
  attachments: MobileAttachment[];
  quotes: MobileQuote[];
} {
  const attachments: MobileAttachment[] = [];
  const quotes: MobileQuote[] = [];
  let text = content.replace(
    FILE_MARKER_RE,
    (_marker, id: string, name: string, path: string, kind) => {
      attachments.push({
        id,
        name,
        mime: mimeOf(name, kind === "directory"),
        size: knownSizes.get(path) ?? null,
      });
      return `<file:${attachments.length - 1}>`;
    },
  );
  text = text.replace(QUOTE_MARKER_RE, (marker, json: string) => {
    const quote = parseQuote(json);
    if (!quote) return marker;
    quotes.push(quote);
    return "";
  });
  // 只有摘掉引用留下的空白要收拾；附件占位符与正文的换行原样保留。
  return { text: quotes.length > 0 ? text.trim() : text, attachments, quotes };
}

/**
 * 消息窗口里一条消息的正文：用户消息摘附件与引用；Agent 回复里的 ```stabledge-chart 图表块
 * 手机不渲染，换成 Markdown 表格（未闭合的围栏保持原样，增量推送仍是前缀延长）。
 */
export function splitMessage(
  content: string,
  isUser: boolean,
): { text: string; attachments: MobileAttachment[]; quotes: MobileQuote[] } {
  if (isUser) return splitAttachments(content.trim());
  return { text: chartTextForSurface(content.trim(), "mobile"), attachments: [], quotes: [] };
}

export function resetAttachmentSizesForTest(): void {
  knownSizes.clear();
}
