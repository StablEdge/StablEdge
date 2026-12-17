/**
 * 按对话记的思考强度（`effortByThread`）：目前只有 Agent 新建的对话会记——用户在新建确认卡上
 * 选的强度属于那条对话，不能写进全局按模型的记忆（`effortByModel`），否则会改到别的对话。
 *
 * 解析口径：对话记过、且仍在该对话当前模型的档位菜单里时用它；否则与以前一样按
 * `resolveModelEffort`（用户按模型的记忆 → 服务端默认档）。用户之后在这条对话里自己切模型或
 * 强度时，`modelStore` 会撤掉这条记录，以用户的新选择为准。
 *
 * 不 import `modelStore`（它依赖本文件），调用方自己给出对话当前的模型 key。
 */
import { type ChatModel, DEFAULT_EFFORT_ID, EFFORT_RANK, resolveModelEffort } from "./modelCatalog";

export interface ThreadEffortState {
  models: ChatModel[];
  effortByModel: Record<string, string>;
  /** 旧快照 / 测试替身可能没有这张表，缺失等同空表。 */
  effortByThread?: Record<string, string>;
}

/** `effortId` 是否在 `modelKey` 的档位菜单里。 */
export function modelOffersEffort(
  models: ChatModel[],
  modelKey: string,
  effortId: string,
): boolean {
  const model = models.find((candidate) => candidate.key === modelKey);
  return Boolean(model?.thinkingEfforts?.some((effort) => effort.id === effortId));
}

/**
 * 把 `effortId` 搬到 `modelKey` 上：菜单里有就原样用，否则按 `EFFORT_RANK` 取最近一档（等距取低的一档）。
 * 档位不在排序表里、或模型没有档位菜单时返回 null，由调用方回落 `resolveModelEffort`。
 * 「默认」不是强度档：目标模型没有它时不就近映射（否则会落到排在它旁边的「最大」），
 * 也不作为就近搜索的候选。
 */
export function nearestOfferedEffort(
  models: ChatModel[],
  modelKey: string,
  effortId: string | null | undefined,
): string | null {
  if (!effortId) return null;
  if (modelOffersEffort(models, modelKey, effortId)) return effortId;
  const rank = EFFORT_RANK[effortId];
  const efforts = models.find((candidate) => candidate.key === modelKey)?.thinkingEfforts ?? [];
  if (rank === undefined || effortId === DEFAULT_EFFORT_ID) return null;
  let best: { id: string; distance: number; rank: number } | null = null;
  for (const effort of efforts) {
    const candidateRank = EFFORT_RANK[effort.id];
    if (candidateRank === undefined || effort.id === DEFAULT_EFFORT_ID) continue;
    const distance = Math.abs(candidateRank - rank);
    const closer = !best || distance < best.distance;
    const tieLower = best && distance === best.distance && candidateRank < best.rank;
    if (closer || tieLower) best = { id: effort.id, distance, rank: candidateRank };
  }
  return best?.id ?? null;
}

/** 对话实际生效的思考强度：对话自己记住的（仍有效时）优先，否则按模型解析。 */
export function resolveThreadEffort(
  state: ThreadEffortState,
  threadId: string | null | undefined,
  modelKey: string,
): string | null {
  const pinned = threadId ? state.effortByThread?.[threadId] : undefined;
  if (pinned && modelOffersEffort(state.models, modelKey, pinned)) return pinned;
  return resolveModelEffort(state.models, modelKey, state.effortByModel);
}

/** 叠上对话记住的强度后的「按模型记忆」表，供只认 `effortByModel` 的选择器展示。 */
export function threadEffortOverlay(
  effortByModel: Record<string, string>,
  modelKey: string,
  threadEffort: string | undefined,
): Record<string, string> {
  return modelKey && threadEffort ? { ...effortByModel, [modelKey]: threadEffort } : effortByModel;
}

/** 去掉某条对话的记录；没有记录时原样返回（便于 zustand 跳过无变化的更新）。 */
export function withoutThreadEffort(
  current: Record<string, string>,
  threadId: string | null,
): Record<string, string> {
  if (!threadId || !(threadId in current)) return current;
  const { [threadId]: _removed, ...rest } = current;
  return rest;
}

/** 读持久化快照时只保留形状正确的记录。 */
export function normalizeEffortByThread(value: unknown): Record<string, string> {
  const next: Record<string, string> = {};
  if (!value || typeof value !== "object") return next;
  for (const [threadId, effort] of Object.entries(value)) {
    if (threadId && typeof effort === "string" && effort.trim()) next[threadId] = effort.trim();
  }
  return next;
}
