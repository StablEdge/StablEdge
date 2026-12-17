/**
 * 角色槽位的写入与对账推送（设置页角色行、下架弹窗共用 `modelStore.updateAssignment`）。
 *
 * 写入仍是整表 PUT（wire 形态见 `assignmentsToWire`），sidecar 对整表做「全有或全无」的目录
 * 校验：表里只要有一个 key 不在目录里就整笔拒绝。所以发之前要把**本次改的那个槽以外**、已下架的
 * 槽清成 null（按槽位回落规则跟随默认），否则一个旁槽就能让用户怎么改都被退回。
 *
 * - 下架判定只在目录就绪时做（`MODEL_CATALOG_READY`）；没就绪时整表原样发，保持 fail-closed。
 * - 用户选的 key 本身不在目录里时直接拒绝（`MODEL_NOT_FOUND`），不发请求。
 * - 被自动清掉的槽记进 `useDelistedSlotNoticeStore`，弹窗和设置页据此提示「已改为跟随默认」。
 * - 失败时整表回滚并抛出：回滚本身是对的，只是不能再被旁槽触发。
 */
import { requireAccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { DAB_ERROR_CODE } from "../entities/errors";
import {
  useDelistedSlotNoticeStore,
  type ClearedSlot,
} from "../features/model-delisting/delistedSlotNotice";
import { isAutoModelKey, isDelistedModelKey, MODEL_CATALOG_READY } from "./modelCatalog";
import type { ChatModel } from "./modelCatalog";
import {
  AGENT_SLOTS,
  assignmentsToWire,
  extractAssignmentsPayload,
  extractSlotEfforts,
  mergeAssignments,
  nextSlotEfforts,
} from "./modelAssignments";
import type { AgentSlot, SlotEfforts } from "./modelAssignments";

export type { ClearedSlot } from "../features/model-delisting/delistedSlotNotice";

export interface AssignmentCommitResult {
  /** 因引用已下架模型、被顺带清成跟随默认的旁槽。 */
  cleared: ClearedSlot[];
}

/** 用户选的模型不在当前目录里：前端直接拒绝，不发请求。 */
export class ModelNotListedError extends Error {
  readonly code = DAB_ERROR_CODE.MODEL_NOT_FOUND;

  constructor(modelKey: string) {
    super(`Model '${modelKey}' is not in the current catalog`);
    this.name = "ModelNotListedError";
  }
}

interface CatalogView {
  models: readonly Pick<ChatModel, "key" | "thinkingEfforts">[];
  catalogStatus: string;
}

interface AssignmentStoreState extends CatalogView {
  assignments: Record<AgentSlot, string>;
  slotEfforts: SlotEfforts;
}

type AssignmentPatch = Partial<Pick<AssignmentStoreState, "assignments" | "slotEfforts">> & {
  assignmentsLoadError?: string | null;
};

interface AssignmentStore {
  getState(): AssignmentStoreState;
  setState(partial: AssignmentPatch | ((state: AssignmentStoreState) => AssignmentPatch)): void;
}

/** 已下架的槽（`keepSlot` 除外）及其原 key；目录没就绪时一律不判。 */
export function delistedAssignmentSlots(
  assignments: Record<AgentSlot, string>,
  catalog: CatalogView,
  keepSlot?: AgentSlot,
): ClearedSlot[] {
  if (catalog.catalogStatus !== MODEL_CATALOG_READY) return [];
  return AGENT_SLOTS.filter(
    (slot) => slot !== keepSlot && isDelistedModelKey(catalog.models, assignments[slot]),
  ).map((slot) => ({ slot, modelKey: assignments[slot].trim() }));
}

function withoutSlots<T>(table: Partial<Record<AgentSlot, T>>, cleared: readonly ClearedSlot[]) {
  const next = { ...table };
  for (const item of cleared) delete next[item.slot];
  return next;
}

/**
 * 对账推送（sidecar 空表、本地有值时把本地表推回去）前的整表清理：已下架的槽清成跟随默认并上报，
 * 免得一个下架的槽让整份推送被拒、sidecar 一直是空表。
 */
export function sanitizeForRepush(
  current: Record<AgentSlot, string>,
  catalog: CatalogView,
): Record<AgentSlot, string> {
  const cleared = delistedAssignmentSlots(current, catalog);
  useDelistedSlotNoticeStore.getState().report(cleared);
  const next = { ...current };
  for (const item of cleared) next[item.slot] = "";
  return next;
}

/**
 * 采纳读回（或对账推送回写）的指派。本地有具体 key、读回变成空的槽记成「可能因下架被清掉」：
 * 宿主恢复推送会剔掉已下架的槽（`model_assignments_store.rs`），前端不这样记就无从提示。
 * 是否真的下架由显示方按目录再判。
 */
export function adoptLoadedAssignments(
  store: AssignmentStore,
  current: Record<AgentSlot, string>,
  resp: unknown,
): void {
  const merged = mergeAssignments(current, extractAssignmentsPayload(resp));
  const dropped = AGENT_SLOTS.filter(
    (slot) => current[slot] && !isAutoModelKey(current[slot]) && !merged[slot],
  ).map((slot) => ({ slot, modelKey: current[slot].trim() }));
  useDelistedSlotNoticeStore.getState().report(dropped);
  store.setState({
    assignments: merged,
    slotEfforts: extractSlotEfforts(resp) ?? {},
    assignmentsLoadError: null,
  });
}

/** 设槽位模型（可同时设档位，原子提交）；不给档位时原档位对新模型无效就清掉。失败回滚并抛出。 */
export async function commitAssignment(
  store: AssignmentStore,
  slot: AgentSlot,
  key: string,
  effortId?: string,
): Promise<AssignmentCommitResult> {
  const { assignments: previous, slotEfforts: previousEfforts, ...catalog } = store.getState();
  const nextKey = isAutoModelKey(key) ? "" : key.trim();
  const catalogReady = catalog.catalogStatus === MODEL_CATALOG_READY;
  if (catalogReady && isDelistedModelKey(catalog.models, nextKey)) {
    throw new ModelNotListedError(nextKey);
  }
  const cleared = delistedAssignmentSlots(previous, catalog, slot);
  const next = { ...previous, [slot]: nextKey };
  for (const item of cleared) next[item.slot] = "";
  const modelEfforts = catalog.models.find((model) => model.key === nextKey)?.thinkingEfforts;
  const efforts = withoutSlots(
    nextSlotEfforts(previousEfforts, slot, modelEfforts, effortId),
    cleared,
  );
  // 「已改为跟随默认」的提示与乐观写入同时生效、同时回滚：弹窗里旁槽那一行不会先消失再出现。
  const notice = useDelistedSlotNoticeStore.getState();
  const previousCleared = notice.cleared;
  store.setState({ assignments: next, slotEfforts: efforts });
  notice.report(cleared);
  try {
    // 旁槽清成 null 时 sidecar 会一并清掉它们的档位，档位补丁只需带本槽。
    const resp = await invokeCmd(CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
      assignments: assignmentsToWire(next, { [slot]: efforts[slot] ?? null }),
      scopeToken: requireAccountScopeToken(),
    });
    const data = extractAssignmentsPayload(resp);
    store.setState((state) => ({
      assignments: mergeAssignments(state.assignments, data),
      slotEfforts: extractSlotEfforts(resp) ?? state.slotEfforts,
    }));
  } catch (error) {
    store.setState({ assignments: previous, slotEfforts: previousEfforts });
    useDelistedSlotNoticeStore.setState({ cleared: previousCleared });
    throw error;
  }
  useDelistedSlotNoticeStore.getState().settle(slot);
  return { cleared };
}
