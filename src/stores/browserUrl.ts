/**
 * 浏览器标签的地址纯函数：本地路径转 `file://`、地址栏输入归一化与搜索兜底。
 *
 * 从 `editorTabs.ts` 拆出，`editorTabs` 仍重导出这些函数，原有引用路径不变。
 * 只含纯函数，不触状态、不调 IPC。
 */
import {
  BROWSER_ALLOWED_URL_SCHEMES,
  DEFAULT_SEARCH_ENGINE_ID,
  searchEngineDef,
} from "../components/editor/constants";

/**
 * 把本地文件的绝对路径转成可被浏览器标签加载的真实 `file://` URL（本地 HTML 预览）。
 *
 * 传“真实绝对地址”而非 `data:` 内联：`file:` origin 下同目录相对资源（`./x.css`
 * / `./app.js` / `assets/...`）能正常解析，这是无框架/无端口静态页预览的关键。
 * 安全侧由宿主命令 `browser_tab_create` / `navigate` 对 `file:` 路径做工作区
 * scope 校验兜底（§6），前端只负责把 OS 绝对路径编码成合法 URL。
 *
 * Windows（`D:\a\b.html`）→ `file:///D:/a/b.html`；POSIX（`/a/b.html`）→
 * `file:///a/b.html`。逐段 `encodeURIComponent` 处理空格/中文/特殊字符，保留路径
 * 分隔符与盘符冒号。
 */
export function absolutePathToFileUrl(absPath: string): string {
  // Windows 的 `canonicalize()` 会带上 `\\?\` extended-length 前缀（网络路径为
  // `\\?\UNC\`）。它是给 Win32 API 看的内部表示，Win32 认它、URL 不认：`?` 被逐段
  // 编码成 `%3F`，拼出 `file:////%3F/D:/…` 这种打不开的地址。宿主的写入端与读取
  // 端都已去前缀，这里再兜一道——脏路径可能来自任何上游，代价不该由用户承担。
  const verbatim = absPath.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  const slashed = verbatim.replace(/\\/g, "/");
  const withLeading = slashed.startsWith("/") ? slashed : `/${slashed}`;
  const encoded = withLeading
    .split("/")
    // 盘符段（如 `D:`）原样保留；其余段编码（split 后段内已无 `/`）。
    .map((seg) => (/^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  return `file://${encoded}`;
}

/**
 * 把用户输入归一化为可加载的 URL。无 scheme 时按 `https://` 补全；scheme 不
 * 在白名单（http/https/data/about）内返回 `null`。纯函数，供地址栏校验与单测。
 */
export function normalizeBrowserUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (!BROWSER_ALLOWED_URL_SCHEMES.includes(parsed.protocol as never)) return null;
  return parsed.toString();
}

const FILE_SCHEME_RE = /^file:/i;
const FILE_URL_DRIVE_RE = /^\/([a-zA-Z]):/;
const FILE_URL_ROOT_PATH = "/";

/**
 * `file:` 地址单独归一化（不进 {@link normalizeBrowserUrl} 的白名单）：反斜杠转正斜杠、
 * 盘符统一大写；保留 `#` 片段（页内锚点仍可用）。不是 file 地址、解析失败或没有路径时
 * 返回 null。能否访问由宿主的工作区范围校验决定，前端不做范围判断。
 */
export function normalizeFileUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!FILE_SCHEME_RE.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "file:" || parsed.pathname === FILE_URL_ROOT_PATH) return null;
  parsed.pathname = parsed.pathname.replace(FILE_URL_DRIVE_RE, (_m, drive: string) => {
    return `/${drive.toUpperCase()}:`;
  });
  return parsed.toString();
}

/** 地址栏 / 导航用：file 地址走 {@link normalizeFileUrl}，其余走白名单归一化。 */
export function normalizeNavigableUrl(input: string): string | null {
  return FILE_SCHEME_RE.test(input.trim()) ? normalizeFileUrl(input) : normalizeBrowserUrl(input);
}

/** 标签去重用的地址键：file 地址盘符大写并去掉 `#` 片段；其它地址原样。 */
export function browserUrlKey(url: string): string {
  const file = normalizeFileUrl(url);
  if (!file) return url;
  const hash = file.indexOf("#");
  return hash >= 0 ? file.slice(0, hash) : file;
}

/** 两个标签地址是否指向同一页面（见 {@link browserUrlKey}）。 */
export function sameTabUrl(a: string, b: string): boolean {
  return browserUrlKey(a) === browserUrlKey(b);
}

const HAS_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const LOCALHOST_RE = /^localhost(:\d+)?(\/.*)?$/i;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/;
const DOMAIN_HOST_RE =
  /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/;

/**
 * 粗粒度判断输入"长得像 URL"还是搜索关键词：显式 scheme / localhost / IPv4 /
 * 形如 `a.b` 的域名一律当 URL；含空白或没有点号的单词当关键词。跟主流浏览器
 * 地址栏（omnibox）的启发式一致——句子/关键词几乎不会被误判成网址。
 */
function looksLikeUrl(trimmed: string): boolean {
  if (HAS_SCHEME_RE.test(trimmed)) return true;
  if (/\s/.test(trimmed)) return false;
  if (LOCALHOST_RE.test(trimmed)) return true;
  if (IPV4_RE.test(trimmed)) return true;
  const host = trimmed.split(/[/?#]/)[0]!.split(":")[0]!;
  return DOMAIN_HOST_RE.test(host);
}

/**
 * 地址栏统一入口：能解析成 URL 就直接导航；解析不出来（一句话 / 关键词）就
 * 用所选搜索引擎兜底拼一个搜索结果页 URL——像真实浏览器地址栏一样，非空
 * 输入永远有地方可去，只有空输入才返回 `null`（供调用方决定要不要提示）。
 */
export function resolveAddressBarUrl(
  input: string,
  engineId: string = DEFAULT_SEARCH_ENGINE_ID,
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (looksLikeUrl(trimmed)) {
    const normalized = normalizeNavigableUrl(trimmed);
    if (normalized) return normalized;
  }
  return searchEngineDef(engineId).buildUrl(trimmed);
}
