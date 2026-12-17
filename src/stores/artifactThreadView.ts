/**
 * 「本对话」产物视图：直接按 thread_id 向宿主分页查询，有自己的游标、总数与分组计数。
 *
 * 不从「全部」的分页结果里挑——对话一多，本对话的产物会散在全局很多页之后。
 */
import { AGENT_OUTPUT_RECENT_PAGE_SIZE } from "../entities/agent-output/constants";
import type {
  AgentOutputCursor,
  AgentOutputRecentPage,
  AgentOutputRow,
} from "../generated/commands";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

export interface ArtifactThreadView {
  /** 当前视图对应的对话；null 表示还没加载过。 */
  threadId: string | null;
  items: AgentOutputRow[];
  nextCursor: AgentOutputCursor | null;
  /** 宿主返回的本对话总数；未加载时为 null。 */
  total: number | null;
  /** 与 `boundaries` 对应的分组计数（长度 = boundaries.length + 1）。 */
  groupCounts: number[] | null;
  /** 本次查询用的分组下界（非递增秒）；本地增删时据此给对应分组加减。 */
  boundaries: number[];
  loading: boolean;
  error: boolean;
}

export const EMPTY_THREAD_VIEW: ArtifactThreadView = {
  threadId: null,
  items: [],
  nextCursor: null,
  total: null,
  groupCounts: null,
  boundaries: [],
  loading: false,
  error: false,
};

export function sortArtifactRows(rows: Iterable<AgentOutputRow>): AgentOutputRow[] {
  return [...rows].sort(
    (left, right) => right.created_at - left.created_at || right.id.localeCompare(left.id),
  );
}

export function mergeArtifactRows(
  current: AgentOutputRow[],
  incoming: AgentOutputRow[],
): AgentOutputRow[] {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  return sortArtifactRows(byId.values());
}

export interface RecentPageQuery {
  cursor: AgentOutputCursor | null;
  threadId?: string | null;
  groupBoundaries?: number[] | null;
}

export async function queryRecentPage({
  cursor,
  threadId = null,
  groupBoundaries = null,
}: RecentPageQuery): Promise<AgentOutputRecentPage> {
  return invokeCmd(CMD.AGENT_OUTPUT_LIST_RECENT, {
    cursor,
    limit: AGENT_OUTPUT_RECENT_PAGE_SIZE,
    threadId,
    groupBoundaries,
  });
}

function groupIndex(boundaries: readonly number[], createdAt: number): number {
  const index = boundaries.findIndex((boundary) => createdAt >= boundary);
  return index === -1 ? boundaries.length : index;
}

function adjustCounts(
  view: ArtifactThreadView,
  row: AgentOutputRow,
  delta: number,
): Pick<ArtifactThreadView, "total" | "groupCounts"> {
  const total = view.total === null ? null : Math.max(0, view.total + delta);
  if (!view.groupCounts) return { total, groupCounts: view.groupCounts };
  const index = groupIndex(view.boundaries, row.created_at);
  const groupCounts = view.groupCounts.map((count, position) =>
    position === index ? Math.max(0, count + delta) : count,
  );
  return { total, groupCounts };
}

/** SSE 新到 / 本地登记的一条产物；只影响同一对话的视图，新条目把计数加一。 */
export function upsertIntoThreadView(
  view: ArtifactThreadView,
  row: AgentOutputRow,
): ArtifactThreadView {
  if (view.threadId === null || row.thread_id !== view.threadId) return view;
  const known = view.items.some((item) => item.id === row.id);
  const items = mergeArtifactRows(view.items, [row]);
  return known ? { ...view, items } : { ...view, items, ...adjustCounts(view, row, 1) };
}

export function removeFromThreadView(view: ArtifactThreadView, id: string): ArtifactThreadView {
  const row = view.items.find((item) => item.id === id);
  if (!row) return view;
  return {
    ...view,
    items: view.items.filter((item) => item.id !== id),
    ...adjustCounts(view, row, -1),
  };
}
