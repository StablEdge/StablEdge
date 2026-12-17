/**
 * `~/…` / `~\…` 主目录路径展开。
 *
 * agent 回复与 shell 输出常用 `~/Desktop/a.md` 指代主目录（Windows 上模型也会这么写，
 * 或写成 `~\Desktop\a.md`）；按相对路径处理会被拼到工作区下，永远不存在。主目录由宿主
 * 经 Tauri path API 给出，进程内不变，取一次缓存。只展开当前用户的 `~`，`~other/` 原样返回。
 */
import { homeDir } from "@tauri-apps/api/path";
import { logger } from "./log";

const HOME_TILDE = "~";
const HOME_PREFIX = /^~[\\/]/;
const LEADING_SEPARATORS = /^[\\/]+/;
const TRAILING_SEPARATORS = /[\\/]+$/;
const ANY_SEPARATORS = /[\\/]+/g;
const WINDOWS_SEPARATOR = "\\";
const POSIX_SEPARATOR = "/";

let cachedHome: string | null = null;
let pendingHome: Promise<string | null> | null = null;

export function isHomeRelativePath(path: string): boolean {
  return path === HOME_TILDE || HOME_PREFIX.test(path);
}

function loadHomeDir(): Promise<string | null> {
  if (cachedHome) return Promise.resolve(cachedHome);
  pendingHome ??= homeDir()
    .then((home) => (cachedHome = home || null))
    .catch((err: unknown) => {
      logger.warn("[homeDir] 读取主目录失败", err);
      pendingHome = null;
      return null;
    });
  return pendingHome;
}

/** 分隔符跟随主目录的风格：Windows 主目录含 `\`，拼出来的路径统一用 `\`。 */
function joinHome(home: string, path: string): string {
  const sep = home.includes(WINDOWS_SEPARATOR) ? WINDOWS_SEPARATOR : POSIX_SEPARATOR;
  const rest = path
    .slice(HOME_TILDE.length)
    .replace(LEADING_SEPARATORS, "")
    .replace(ANY_SEPARATORS, sep);
  const root = home.replace(TRAILING_SEPARATORS, "");
  return rest ? `${root}${sep}${rest}` : root;
}

/** 已缓存主目录时同步展开；非 `~` 路径原样返回，主目录未就绪返回 null。 */
export function expandHomePathSync(path: string): string | null {
  if (!isHomeRelativePath(path)) return path;
  return cachedHome ? joinHome(cachedHome, path) : null;
}

/** 展开 `~` / `~/…` / `~\…`；主目录读取失败时原样返回（随后按不存在处理）。 */
export async function expandHomePath(path: string): Promise<string> {
  if (!isHomeRelativePath(path)) return path;
  const home = await loadHomeDir();
  return home ? joinHome(home, path) : path;
}

export function resetHomeDirCacheForTest(): void {
  cachedHome = null;
  pendingHome = null;
}
