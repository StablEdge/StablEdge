import type { StorageOverview as StorageOverviewWire } from "../generated/commands";

/**
 * 存储概览。
 *
 * **口径**（宿主 `commands/storage/types.rs::StorageOverview` 是真相源）：
 * `totalBytes` 是 `user_root` 加插件数据目录（外置时也算），**不含**知识库。
 * 除知识库外的七个分项两两不相交、相加等于 `totalBytes`；「其他」由宿主直接给出，
 * 前端不再用总量去减。`fileCount` 不含 git 目录里的文件。
 */
export interface StorageOverview {
  conversationsCount: number;
  totalBytes: number;
  fileCount: number;
  conversationsDir: string;
  userRoot: string;
  conversationsBytes: number;
  worktreesBytes: number;
  /** `worktreesBytes` 里 git 目录的部分（主要是影子仓库）。 */
  worktreesGitBytes: number;
  databaseBytes: number;
  cacheBytes: number;
  pluginBytes: number;
  pluginDataPath: string;
  aiRuntimeBytes: number;
  otherBytes: number;
  /** 统计时读不了而跳过的条目数；非零时各项是下限。 */
  skippedEntries: number;
  knowledgeBaseBytes: number;
  knowledgeBasePath: string;
  /** 前端拿到结果的时间（毫秒），用于缓存判断与「统计于」提示。 */
  fetchedAtMs: number;
}

/** 概览结果缓存多久：一次统计要遍历整个应用目录，进设置页不必每次都重来。 */
export const STORAGE_OVERVIEW_TTL_MS = 3 * 60 * 1000;

export interface LoadStorageOverviewOptions {
  /** 忽略缓存重新统计（清理、迁移之后，或用户点「刷新」）。 */
  force?: boolean;
}

export function isStorageOverviewFresh(
  overview: StorageOverview | null,
  nowMs: number,
): overview is StorageOverview {
  return overview !== null && nowMs - overview.fetchedAtMs < STORAGE_OVERVIEW_TTL_MS;
}

export function storageOverviewFromWire(
  resp: StorageOverviewWire,
  fetchedAtMs: number,
): StorageOverview {
  return {
    conversationsCount: resp.conversations_count,
    totalBytes: resp.total_bytes,
    fileCount: resp.file_count,
    conversationsDir: resp.conversations_dir,
    userRoot: resp.user_root,
    conversationsBytes: resp.conversations_bytes,
    worktreesBytes: resp.worktrees_bytes,
    worktreesGitBytes: resp.worktrees_git_bytes,
    databaseBytes: resp.database_bytes,
    cacheBytes: resp.cache_bytes,
    pluginBytes: resp.plugin_bytes,
    pluginDataPath: resp.plugin_data_path,
    aiRuntimeBytes: resp.ai_runtime_bytes,
    otherBytes: resp.other_bytes,
    skippedEntries: resp.skipped_entries,
    knowledgeBaseBytes: resp.knowledge_base_bytes,
    knowledgeBasePath: resp.knowledge_base_path,
    fetchedAtMs,
  };
}
