/**
 * 已归档项目的判定与过滤（0.4.7）。宿主返回的项目列表包含已归档项目，
 * 给用户挑项目的列表用 {@link visibleWorkspaces} 滤掉；按 uuid 查名字、查存在性的地方用原列表。
 */
import type { WorkspaceInfo } from "../../generated/commands";

type Archivable = Pick<WorkspaceInfo, "archived_at">;

/** `archived_at` 是 RFC3339 字符串即已归档，`null` 为未归档。 */
export function isWorkspaceArchived(ws: Archivable): boolean {
  return typeof ws.archived_at === "string";
}

/**
 * 未归档的项目。输入里没有归档项时原样返回同一个数组引用，
 * 放在 `useMemo` 里不会让下游每次拿到新数组而重渲染。
 */
export function visibleWorkspaces<T extends Archivable>(list: T[]): T[];
export function visibleWorkspaces<T extends Archivable>(list: readonly T[]): readonly T[];
export function visibleWorkspaces<T extends Archivable>(list: readonly T[]): readonly T[] {
  return list.some(isWorkspaceArchived) ? list.filter((ws) => !isWorkspaceArchived(ws)) : list;
}
