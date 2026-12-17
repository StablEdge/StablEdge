/**
 * 「复制路径」写进剪贴板的文本：用户粘到资源管理器 / 访达 / 终端里能直接找到的本机绝对路径。
 *
 * 媒体项的 `path` 来源不一：工具卡（截图、view_image、analyze_image）直接用工具入参 / 产物里的原文，
 * 可能是工作区相对路径、`/` 分隔的 Windows 路径、canonicalize 留下的 `\\?\` 前缀、`file://` 或
 * 资源协议 URL、`~/…`。这里统一还原，Windows 路径一律用 `\`。
 */
import { expandHomePath, expandHomePathSync, isHomeRelativePath } from "../../../platform/homeDir";
import { fileUrlToLocalPath } from "../../../components/Chat/localPathRef";
import {
  isAbsolutePath,
  resolveWorkspacePath,
  stripWindowsVerbatimPrefix,
} from "../../../stores/workspacePath";

const FILE_URL = /^file:/i;
/** Tauri `convertFileSrc` 的产物：Windows `http(s)://asset.localhost/<编码路径>`，macOS `asset://localhost/<编码路径>`。 */
const ASSET_URL = /^(?:asset:\/\/localhost|https?:\/\/asset\.localhost)\/(.*)$/i;
/** `/D:/a.png`：URL 路径段去掉协议后留下的形式。 */
const SLASH_BEFORE_DRIVE = /^\/(?=[a-z]:[\\/])/i;
/** 盘符路径或 UNC：按 Windows 路径处理，分隔符统一成 `\`。 */
const WINDOWS_PATH = /^(?:[a-z]:[\\/]|\\\\)/i;
const PERCENT_ESCAPE = /%[0-9a-f]{2}/i;
/** 相对路径开头的 `./`：拼到工作区根后没有意义。 */
const LEADING_DOT_SEGMENTS = /^(?:\.[\\/])+/;

function decodeOr(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** URL 形式的来源 → 本机路径；不是 URL 原样返回。 */
function urlToLocalPath(source: string): string {
  if (FILE_URL.test(source)) return fileUrlToLocalPath(source) ?? source;
  const asset = ASSET_URL.exec(source);
  if (asset) return decodeOr(asset[1].replace(/[?#].*$/, ""));
  return source;
}

/** 除 `~` 展开以外的全部还原（同步，供点击处理里直接写剪贴板）。 */
function normalizeWithoutHome(raw: string): string {
  let path = urlToLocalPath(raw.trim());
  // Markdown 等处 encodeURI 过的路径：解码后才是绝对路径时才采用，避免误伤文件名里的 `%`。
  if (!isAbsolutePath(path) && PERCENT_ESCAPE.test(path)) {
    const decoded = decodeOr(path);
    if (isAbsolutePath(decoded)) path = decoded;
  }
  return stripWindowsVerbatimPrefix(path).replace(SLASH_BEFORE_DRIVE, "");
}

function finish(path: string): string {
  const absolute =
    isAbsolutePath(path) || isHomeRelativePath(path)
      ? path
      : resolveWorkspacePath(path.replace(LEADING_DOT_SEGMENTS, ""));
  return WINDOWS_PATH.test(absolute) ? absolute.replace(/\//g, "\\") : absolute;
}

/**
 * 同步还原；`~/…` 而主目录还没缓存时返回 null（调用方改走 {@link mediaClipboardPath}）。
 * 相对路径按当前工作区根解析；没有工作区时只能原样返回。
 */
export function mediaClipboardPathSync(raw: string): string | null {
  const path = normalizeWithoutHome(raw);
  const expanded = expandHomePathSync(path);
  return expanded === null ? null : finish(expanded);
}

export async function mediaClipboardPath(raw: string): Promise<string> {
  const sync = mediaClipboardPathSync(raw);
  if (sync !== null) return sync;
  return finish(await expandHomePath(normalizeWithoutHome(raw)));
}
