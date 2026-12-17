/**
 * 角色槽位清单，顺序即设置页角色行的渲染顺序。
 *
 * 必须与 sidecar `python/app/agent/model_slots.py::MODEL_ROLE_SLOTS` 逐字一致
 * ——槽位名同时是 `PUT /api/v1/settings/models` 的 wire 字段名，对不上的槽会被
 * Pydantic 静默丢弃（`extra` 默认 ignore），表现为"设置页配了没反应且不报错"。
 * 各槽的消费端与回落语义见该 Python 模块头注（真源在那边，别在这里复述）。
 *
 * `agent` 排首位是因为它是其余各槽的回落目标；对话区显式选择的具体模型会在
 * sidecar 请求装配时覆盖本槽。
 */
import { captureAccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { ERROR_CODE } from "../platform/errorCodes";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";

const SUBAGENT_SLOTS = ["subagent_fast", "subagent", "subagent_deep"] as const;
export const AGENT_SLOTS = ["agent", "planner", "critic", ...SUBAGENT_SLOTS, "vision"] as const;

export type AgentSlot = (typeof AGENT_SLOTS)[number];
/**
 * 槽位 → 思考强度档位 id。按槽位记（不是对话区那张按模型的 `effortByModel`）：两个槽选同一
 * 模型也各用各的档位。没有条目 = 模型默认档。
 */
export type SlotEfforts = Partial<Record<AgentSlot, string>>;
/** wire 上与槽位并列的档位表字段（sidecar `settings_models.EFFORTS_FIELD`）。 */
export const EFFORTS_FIELD = "efforts";
export type AssignmentWire = Partial<Record<AgentSlot, string | null>> & {
  [EFFORTS_FIELD]?: Partial<Record<AgentSlot, string | null>>;
};

function envelopeData(resp: unknown): Record<string, unknown> {
  if (!resp || typeof resp !== "object") return {};
  const obj = resp as Record<string, unknown>;
  return obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : obj;
}

/** 响应里的槽位档位表；老 sidecar 不带这个字段时返回 `null`（调用方保留本地值）。 */
export function extractSlotEfforts(resp: unknown): SlotEfforts | null {
  const raw = envelopeData(resp)[EFFORTS_FIELD];
  if (!raw || typeof raw !== "object") return null;
  const table = raw as Record<string, unknown>;
  const next: SlotEfforts = {};
  for (const slot of AGENT_SLOTS) {
    const value = table[slot];
    if (typeof value === "string" && value.trim()) next[slot] = value.trim();
  }
  return next;
}

/**
 * 槽位换模型（或显式选档位）后的档位表。显式给了 `effortId` 就用它；否则原档位对新模型
 * 仍有效才保留，无效（或槽被清空）就去掉，回到模型默认档。
 */
export function nextSlotEfforts(
  current: SlotEfforts,
  slot: AgentSlot,
  modelEfforts: readonly { id: string }[] | undefined,
  effortId?: string,
): SlotEfforts {
  const { [slot]: previous, ...rest } = current;
  const candidate = effortId ?? previous;
  if (!modelEfforts || !candidate || !modelEfforts.some((effort) => effort.id === candidate)) {
    return rest;
  }
  return { ...rest, [slot]: candidate };
}

/**
 * 档位已不在本槽模型档位菜单里的槽（模型改了档位 id 或下线了某档）。槽的模型不在目录里时
 * 无从判断，不算失效（下线模型由替换提示处理）。
 */
export function staleEffortSlots(
  efforts: SlotEfforts,
  assignments: Record<AgentSlot, string>,
  models: readonly { key: string; thinkingEfforts?: readonly { id: string }[] }[],
): AgentSlot[] {
  return AGENT_SLOTS.filter((slot) => {
    const effortId = efforts[slot];
    const model = models.find((candidate) => candidate.key === assignments[slot]);
    return !!effortId && !!model && !(model.thinkingEfforts ?? []).some((e) => e.id === effortId);
  });
}

interface SlotEffortStore {
  getState(): {
    models: readonly { key: string; thinkingEfforts?: readonly { id: string }[] }[];
    assignments: Record<AgentSlot, string>;
    slotEfforts: SlotEfforts;
  };
  setState(partial: { slotEfforts: SlotEfforts }): void;
}

/**
 * 去掉失效的槽位档位（见 {@link staleEffortSlots}）：本地先去掉，再只给这些槽发 null（宿主随之落盘），
 * 免得旧 id 一直被推回 sidecar、当 `reasoning_effort` 发出去。模型目录或指派加载完后各调一次。
 */
export async function pruneStaleSlotEfforts(store: SlotEffortStore): Promise<void> {
  const { models, assignments, slotEfforts } = store.getState();
  const stale = staleEffortSlots(slotEfforts, assignments, models);
  const scopeToken = captureAccountScopeToken();
  if (stale.length === 0 || !scopeToken) return;
  const kept = { ...slotEfforts };
  for (const slot of stale) delete kept[slot];
  store.setState({ slotEfforts: kept });
  try {
    await invokeCmd(CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
      assignments: assignmentsToWire(
        assignments,
        Object.fromEntries(stale.map((slot) => [slot, null])),
      ),
      scopeToken,
    });
  } catch (error) {
    logger.warn("prune stale slot efforts failed", error);
  }
}

/** 把 sidecar 回写的指派叠到本地：回写里出现的槽以回写为准，没出现的保留本地（`auto` 视为未配置）。 */
export function mergeAssignments(
  current: Record<AgentSlot, string>,
  incoming: Partial<Record<AgentSlot, string>>,
): Record<AgentSlot, string> {
  return Object.fromEntries(
    AGENT_SLOTS.map((slot) => [
      slot,
      Object.prototype.hasOwnProperty.call(incoming, slot)
        ? incoming[slot] || ""
        : current[slot] === "auto"
          ? ""
          : current[slot] || "",
    ]),
  ) as Record<AgentSlot, string>;
}

export function hasConcreteAssignment(assignments: Record<AgentSlot, string>): boolean {
  return Object.values(assignments).some(Boolean);
}

export function extractAssignmentsPayload(resp: unknown): Partial<Record<AgentSlot, string>> {
  const payload = envelopeData(resp);
  const next: Partial<Record<AgentSlot, string>> = {};
  for (const slot of AGENT_SLOTS) {
    const value = payload[slot];
    if (typeof value === "string") {
      const normalized = value.trim();
      next[slot] = normalized.toLowerCase() === "auto" ? "" : normalized;
    } else if (value === null) {
      next[slot] = "";
    }
  }
  return next;
}

/**
 * 读取指派失败：记 error 日志（logger 统一脱敏），返回写进 store 错误态的稳定错误码。
 * 本地旧值仍保留，但界面凭这个错误态知道它们未必在 sidecar 生效。
 */
export function assignmentsLoadErrorCode(error: unknown): string {
  // 按形状取 code 而不是 instanceof CommandError：调用方测试常只 mock invoke 模块的部分导出。
  const raw = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  const code = typeof raw === "string" && raw ? raw : ERROR_CODE.INTERNAL_UNKNOWN;
  logger.error("[models] load assignments failed", {
    code,
    message: error instanceof Error ? error.message : String(error),
  });
  return code;
}

/**
 * 完整设置快照的 wire 形态：未配置槽必须是 null，绝不发送空串或 auto。
 * Sidecar 契约：字段省略=不修改，显式 null=清槽；服务端须通过 fields_set 区分两者。
 * `effortPatch` 只发要改的槽（值为 null = 清掉），没出现的槽 sidecar 不动：本地档位表不持久化，
 * 首屏未加载完、加载失败或多窗口时可能是空表 / 旧表，发整张会把别的槽的档位清掉并被宿主落盘。
 * 没配模型的槽一律发 null。不给则不动档位。
 */
export function assignmentsToWire(
  assignments: Record<AgentSlot, string>,
  effortPatch?: Partial<Record<AgentSlot, string | null>>,
): AssignmentWire {
  const wire = Object.fromEntries(
    AGENT_SLOTS.map((slot) => {
      const value = assignments[slot]?.trim() ?? "";
      return [slot, value && value.toLowerCase() !== "auto" ? value : null];
    }),
  ) as AssignmentWire;
  if (effortPatch) {
    wire[EFFORTS_FIELD] = Object.fromEntries(
      AGENT_SLOTS.filter((slot) => slot in effortPatch).map((slot) => [
        slot,
        wire[slot] ? (effortPatch[slot] ?? null) : null,
      ]),
    );
  }
  return wire;
}
