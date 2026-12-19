import type { AgentOutputRow } from "../../generated/commands";
import { formatDate, getLocale } from "../../i18n";
import { hostHasPlugins } from "../../platform/hostPlugins";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";
import { ARTIFACT_PEEK_MAX_ROWS, ARTIFACT_PEEK_ROW_PX } from "./drawerConstants";
import type { ArtifactItem } from "./types";

const MS_PER_SECOND = 1000;

export function fileExtension(fileName: string): string {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

/** 插件包（`.seplugin`）是可安装产物；不开放插件的系统上不算，产物卡不出「安装」。 */
export function isPluginPackage(fileName: string): boolean {
  return hostHasPlugins() && isPluginPackagePath(fileName);
}

export function toArtifactItem(row: AgentOutputRow): ArtifactItem {
  return {
    id: row.id,
    fileName: row.file_name,
    storedPath: row.stored_path,
    fileSize: row.file_size,
    mimeType: row.mime_type,
    threadId: row.thread_id,
    turnId: row.turn_id,
    title: row.title,
    description: row.description,
    source: row.source,
    primary: row.primary,
    createdAt: row.created_at,
  };
}

/** 收起小窗列表区高度：条数 × 行高，超过上限后固定、内部滚动。 */
export function artifactPeekListHeight(count: number): number {
  return Math.min(count, ARTIFACT_PEEK_MAX_ROWS) * ARTIFACT_PEEK_ROW_PX;
}

export function artifactDisplayTitle(row: AgentOutputRow): string {
  return row.title || row.file_name;
}

/** 行尾时间：今天只写时刻，更早的写月日，与分组标题互补、不重复年份。 */
export function formatArtifactTime(createdAtSeconds: number, now = new Date()): string {
  return formatPeekTimeMs(createdAtSeconds * MS_PER_SECOND, now);
}

/** 同 `formatArtifactTime`，入参是毫秒（问题表的时间戳）。 */
export function formatPeekTimeMs(createdAtMs: number, now = new Date()): string {
  if (!createdAtMs) return "";
  const created = new Date(createdAtMs);
  const sameDay = created.toDateString() === now.toDateString();
  return formatDate(
    created,
    getLocale(),
    sameDay ? { timeStyle: "short" } : { month: "short", day: "numeric" },
  );
}
