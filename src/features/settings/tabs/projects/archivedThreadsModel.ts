/**
 * 设置 › 已归档对话：只列自己归档过的对话（`thread.archivedAt` 有值），按归档时间倒序。
 * 因项目归档而一起收起的对话不写 `archivedAt`，不出现在这里（契约 §1.2）。
 */
import type { Thread } from "../../../../entities/chat/coreTypes";
import type { ProjectEntry } from "./projectsModel";
import { isProjectArchived } from "./projectsModel";

export interface ArchivedThreadRow {
  thread: Thread;
  archivedAt: number;
  /** 所属项目；全局对话或项目已被删除时为 null。 */
  project: Pick<ProjectEntry, "uuid" | "name" | "archived_at"> | null;
}

export function buildArchivedThreads(
  threads: readonly Thread[],
  projects: readonly Pick<ProjectEntry, "uuid" | "name" | "archived_at">[],
  query: string,
): ArchivedThreadRow[] {
  const byUuid = new Map(projects.map((project) => [project.uuid, project]));
  const needle = query.trim().toLocaleLowerCase();
  const rows: ArchivedThreadRow[] = [];
  for (const thread of threads) {
    if (thread.archivedAt === null || thread.archivedAt === undefined) continue;
    const project = thread.workspaceUuid ? (byUuid.get(thread.workspaceUuid) ?? null) : null;
    if (
      needle &&
      !thread.title.toLocaleLowerCase().includes(needle) &&
      !project?.name.toLocaleLowerCase().includes(needle)
    ) {
      continue;
    }
    rows.push({ thread, archivedAt: thread.archivedAt, project });
  }
  return rows.sort((a, b) => b.archivedAt - a.archivedAt);
}

/** 恢复后仍看不到：所属项目本身也归档了，要先恢复项目。 */
export function restoreStillHidden(row: ArchivedThreadRow): boolean {
  return row.project !== null && isProjectArchived(row.project);
}
