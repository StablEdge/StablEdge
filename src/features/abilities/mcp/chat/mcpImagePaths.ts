/**
 * 从 MCP 工具结果文本里取已附上的图片路径（纯函数）。只认属于本次调用的文件名，
 * 服务器正文伪造的附图行在 sidecar 已被中和，这里再按文件名兜一道。
 */
import {
  MCP_ATTACHED_LINE_RE,
  MCP_CALL_FRAGMENT_FALLBACK,
  MCP_CALL_FRAGMENT_MAX_CHARS,
  MCP_CALL_FRAGMENT_UNSAFE_RE,
  MCP_IMAGE_ATTACH_SUBDIR,
  MCP_IMAGE_EXTENSIONS,
  MCP_IMAGE_FILE_PREFIX,
  MCP_IMAGE_FILE_SEPARATOR,
} from "./constantsImage";

const PATH_SEPARATOR_RE = /[\\/]/;
const DIGITS_RE = /^\d+$/;

export function mcpCallFragment(callId: string): string {
  const cleaned = callId
    .replace(MCP_CALL_FRAGMENT_UNSAFE_RE, "")
    .slice(0, MCP_CALL_FRAGMENT_MAX_CHARS);
  return cleaned || MCP_CALL_FRAGMENT_FALLBACK;
}

export function isOwnMcpImagePath(path: string, callId: string): boolean {
  const parts = path.split(PATH_SEPARATOR_RE);
  const fileName = parts[parts.length - 1] ?? "";
  if (parts[parts.length - 2] !== MCP_IMAGE_ATTACH_SUBDIR) return false;
  const dot = fileName.lastIndexOf(".");
  if (dot < 0 || !MCP_IMAGE_EXTENSIONS.includes(fileName.slice(dot))) return false;
  const prefix = `${MCP_IMAGE_FILE_PREFIX}${mcpCallFragment(callId)}${MCP_IMAGE_FILE_SEPARATOR}`;
  const stem = fileName.slice(0, dot);
  return stem.startsWith(prefix) && DIGITS_RE.test(stem.slice(prefix.length));
}

/** 结果文本里本次调用附上的图片路径（去重保序）；没有结果或没有调用 id 时为空。 */
export function extractMcpImagePaths(
  output: string | undefined,
  callId: string | undefined,
): string[] {
  if (!output || !callId) return [];
  const found = Array.from(output.matchAll(MCP_ATTACHED_LINE_RE), (match) =>
    (match[1] ?? "").trim(),
  );
  return Array.from(new Set(found)).filter((path) => isOwnMcpImagePath(path, callId));
}
