import type { StorageOverview } from "../../../../stores/configStore";

/** 「应用数据」的分项：顺序即占比条与列表的顺序。 */
export type StoragePartId =
  | "conversations"
  | "worktrees"
  | "database"
  | "cache"
  | "plugins"
  | "aiRuntime"
  | "other";

export interface StoragePart {
  id: StoragePartId;
  bytes: number;
  /** 占「应用数据」的比例，0–1。 */
  share: number;
  /** 占比条与图例的色块（语义 token）。 */
  swatchClass: string;
}

const SWATCH_CLASS: Record<StoragePartId, string> = {
  conversations: "bg-brand",
  worktrees: "bg-brand-300",
  database: "bg-syntax-string",
  cache: "bg-success",
  plugins: "bg-state-running",
  aiRuntime: "bg-syntax-fn",
  other: "bg-fg-subtle",
};

/** 占比显示保留一位小数。 */
const PERCENT_SCALE = 1000;
const PERCENT_DIVISOR = 10;

export function storageParts(overview: StorageOverview): StoragePart[] {
  const bytes: Record<StoragePartId, number> = {
    conversations: overview.conversationsBytes,
    worktrees: overview.worktreesBytes,
    database: overview.databaseBytes,
    cache: overview.cacheBytes,
    plugins: overview.pluginBytes,
    aiRuntime: overview.aiRuntimeBytes,
    other: overview.otherBytes,
  };
  const total = overview.totalBytes;
  return (Object.keys(SWATCH_CLASS) as StoragePartId[]).map((id) => ({
    id,
    bytes: bytes[id],
    share: total > 0 ? Math.max(0, bytes[id]) / total : 0,
    swatchClass: SWATCH_CLASS[id],
  }));
}

export function formatShare(share: number): string {
  return String(Math.round(share * PERCENT_SCALE) / PERCENT_DIVISOR);
}
