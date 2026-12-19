/**
 * 专注盯日志文件的设定与文字：盯哪些本机 / SSH 远端文件、命中怎么说、系统终端怎么把输出写进
 * 文件。触发规则（关键词、忽略行）与终端共用 `FocusTerminalRules`，文件没有退出码、只读。
 */
import type { TFunction } from "i18next";
import type { FocusFileSource } from "../../generated/commands";
import { isLinuxHost } from "../../platform/hostPlatform";

/** 与宿主 `file_watch::PATH_MAX_CHARS` 一致。 */
export const MAX_FILE_PATH_CHARS = 1024;
export const MAX_FOCUS_FILES = 8;
export const FILE_PREVIEW_LINES = 6;
/** 远端文件的缩略图每刷一次要跑一条 ssh 命令，比终端刷得慢。 */
export const FILE_PREVIEW_REFRESH_MS = 5000;
/** 一个文件攒着等发的命中最多这么多类，一轮里最多列 `MAX_HITS_PER_TURN` 类。 */
export const MAX_PENDING_HITS = 10;
export const MAX_HITS_PER_TURN = 3;

/** 系统终端：把输出同时写进文件（`-Append` / `-a` 续写，不清掉旧内容）。 */
export const TEE_COMMANDS = {
  powershell: ".\\deploy.ps1 2>&1 | Tee-Object -FilePath D:\\logs\\deploy.log -Append",
  bash: "./deploy.sh 2>&1 | tee -a ~/logs/deploy.log",
} as const;

/** 示例前面标的 shell 名字，原样显示，不翻译。 */
export const TEE_SHELL_LABELS = {
  powershell: "PowerShell",
  bash: "bash",
} as const;

/** 一行示例：shell 名字和命令。 */
export interface TeeCommandRow {
  shell: string;
  command: string;
}

/** 弹窗里列哪几行示例：Linux 上本地终端只有 Bash，只给 bash；其它系统 PowerShell、bash 各一行。 */
export function teeCommandRows(linux: boolean = isLinuxHost()): TeeCommandRow[] {
  const bash = { shell: TEE_SHELL_LABELS.bash, command: TEE_COMMANDS.bash };
  if (linux) return [bash];
  return [{ shell: TEE_SHELL_LABELS.powershell, command: TEE_COMMANDS.powershell }, bash];
}

export interface FocusFileTarget {
  source: FocusFileSource;
  /** SSH 连接名，显示用；本机文件没有。 */
  host?: string;
}

export interface FocusFileHit {
  classId: number;
  keyword: string;
  /** 命中行与前后文，宿主已脱敏。 */
  line: string;
  excerpt: string;
  /** 报出后同类又出现的次数。 */
  repeats: number;
  at: number;
}

export function fileKey(source: FocusFileSource): string {
  return source.kind === "local"
    ? `local:${source.path}`
    : `ssh:${source.profile_id}:${source.path}`;
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 文件的名字：文件名，远端的带上连接名。`t` 须是 chat 命名空间的。 */
export function fileLabel(target: FocusFileTarget, t: TFunction): string {
  const name = fileName(target.source.path);
  return target.source.kind === "ssh"
    ? t("focus.file.sshLabel", { name, host: target.host ?? "SSH" })
    : name;
}

/** 完整位置：本机是路径，远端是 `连接名:路径`。 */
export function filePath(target: FocusFileTarget): string {
  return target.source.kind === "ssh"
    ? `${target.host ?? target.source.profile_id}:${target.source.path}`
    : target.source.path;
}

/** 加一个文件：同一个不重复加，满了原样返回。 */
export function addFileTarget(list: FocusFileTarget[], target: FocusFileTarget): FocusFileTarget[] {
  const key = fileKey(target.source);
  if (list.length >= MAX_FOCUS_FILES || list.some((f) => fileKey(f.source) === key)) return list;
  return [...list, target];
}

function parseSource(value: unknown): FocusFileSource | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.path !== "string" || !raw.path.trim()) return null;
  const path = raw.path.slice(0, MAX_FILE_PATH_CHARS);
  if (raw.kind === "local") return { kind: "local", path };
  if (raw.kind === "ssh" && typeof raw.profile_id === "string" && raw.profile_id) {
    return { kind: "ssh", profile_id: raw.profile_id, path };
  }
  return null;
}

export function parseFileTargets(value: unknown): FocusFileTarget[] {
  if (!Array.isArray(value)) return [];
  return value.reduce<FocusFileTarget[]>((list, item) => {
    const source = parseSource((item as { source?: unknown } | null)?.source);
    if (!source) return list;
    const host = (item as { host?: unknown }).host;
    return addFileTarget(list, { source, ...(typeof host === "string" ? { host } : {}) });
  }, []);
}

/** 一次命中说的是什么：「命中关键词 Exception（同类又出现 37 次，已合并）」。 */
export function fileHitSummary(hit: FocusFileHit, t: TFunction): string {
  const head = t("focus.terminal.hitKeyword", { keyword: hit.keyword });
  return hit.repeats > 0 ? t("focus.file.merged", { head, count: hit.repeats }) : head;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
