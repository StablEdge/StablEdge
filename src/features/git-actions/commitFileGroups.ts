/**
 * 提交弹窗的文件分组：先把未跟踪的构建产物 / 缓存单独拎出来（按产物目录折叠），
 * 其余改动按修改时间（今天 / 近 7 天 / 更早）或顶层目录分组。
 *
 * 只有未跟踪的文件才会被判成产物：已经纳入版本库的文件哪怕在 `build/` 下，也是仓库有意跟踪的。
 */
import type { GitChange } from "../../generated/commands";
import {
  ARTIFACT_DIR_SEGMENTS,
  ARTIFACT_FILE_SUFFIXES,
  type CommitGroupMode,
  DAY_MS,
  RECENT_DAYS,
  ROOT_FOLDER_KEY,
  TIME_BUCKETS,
  type TimeBucket,
} from "./commitFileConstants";
import { relPath } from "./gitPaths";

export interface CommitFileGroup {
  /** 分组键：时间分组是桶名，目录分组 / 产物分组是相对目录。 */
  key: string;
  changes: GitChange[];
}

export interface CommitFileGroups {
  regular: CommitFileGroup[];
  /** 疑似产物，按产物目录（如 `src-tauri/target`）分组，文件多的在前。 */
  artifacts: CommitFileGroup[];
  artifactCount: number;
}

function segmentsOf(rel: string): string[] {
  return rel.split("/").filter(Boolean);
}

/**
 * 相对路径若是产物，返回它所在的产物目录（到命中的目录段为止）；按后缀命中的返回所在目录；
 * 不是产物返回 null。
 */
export function artifactDirOf(rel: string): string | null {
  const parts = segmentsOf(rel);
  const dirs = parts.slice(0, -1);
  const hit = dirs.findIndex((part) => ARTIFACT_DIR_SEGMENTS.has(part.toLowerCase()));
  if (hit >= 0) return dirs.slice(0, hit + 1).join("/");
  const name = (parts[parts.length - 1] ?? "").toLowerCase();
  if (ARTIFACT_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
    return dirs.join("/") || ROOT_FOLDER_KEY;
  }
  return null;
}

export function isArtifactChange(root: string, change: GitChange): boolean {
  return change.status === "untracked" && artifactDirOf(relPath(root, change.path)) !== null;
}

/** 修改时间落在哪个桶；`now` 所在自然日算「今天」。 */
export function timeBucketOf(mtimeMs: number | null | undefined, now: Date): TimeBucket {
  if (mtimeMs == null) return "unknown";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (mtimeMs >= startOfToday) return "today";
  if (mtimeMs >= startOfToday - (RECENT_DAYS - 1) * DAY_MS) return "week";
  return "older";
}

function topFolderOf(rel: string): string {
  const parts = segmentsOf(rel);
  return parts.length > 1 ? parts[0] : ROOT_FOLDER_KEY;
}

function pushTo(map: Map<string, GitChange[]>, key: string, change: GitChange): void {
  const list = map.get(key);
  if (list) list.push(change);
  else map.set(key, [change]);
}

function byTime(changes: readonly GitChange[], now: Date): CommitFileGroup[] {
  const buckets = new Map<string, GitChange[]>();
  for (const change of changes) pushTo(buckets, timeBucketOf(change.mtime_ms, now), change);
  return TIME_BUCKETS.flatMap((key) => {
    const list = buckets.get(key);
    if (!list) return [];
    list.sort((a, b) => (b.mtime_ms ?? 0) - (a.mtime_ms ?? 0));
    return [{ key, changes: list }];
  });
}

function byFolder(root: string, changes: readonly GitChange[]): CommitFileGroup[] {
  const folders = new Map<string, GitChange[]>();
  for (const change of changes) pushTo(folders, topFolderOf(relPath(root, change.path)), change);
  // 仓库根下的散文件排最后，其余按目录名。
  return [...folders.entries()]
    .sort(([a], [b]) => {
      if (a === ROOT_FOLDER_KEY || b === ROOT_FOLDER_KEY) return a === ROOT_FOLDER_KEY ? 1 : -1;
      return a.localeCompare(b);
    })
    .map(([key, list]) => ({ key, changes: list }));
}

export function groupCommitChanges(
  root: string,
  changes: readonly GitChange[],
  mode: CommitGroupMode,
  now: Date = new Date(),
): CommitFileGroups {
  const regular: GitChange[] = [];
  const artifactDirs = new Map<string, GitChange[]>();
  for (const change of changes) {
    const dir = change.status === "untracked" ? artifactDirOf(relPath(root, change.path)) : null;
    if (dir === null) regular.push(change);
    else pushTo(artifactDirs, dir, change);
  }
  const artifacts = [...artifactDirs.entries()]
    .map(([key, list]) => ({ key, changes: list }))
    .sort((a, b) => b.changes.length - a.changes.length || a.key.localeCompare(b.key));
  return {
    regular: mode === "time" ? byTime(regular, now) : byFolder(root, regular),
    artifacts,
    artifactCount: changes.length - regular.length,
  };
}
