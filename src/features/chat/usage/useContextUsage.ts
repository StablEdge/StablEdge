import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadModelKey, useModelStore } from "../../../stores/modelStore";
import { compactThresholds, type CompactThresholds } from "./compactThresholds";
import { primaryContextTokens, resolveUsageModel } from "./contextUsageModel";

/** 接近占满时变色提醒，呼应自动压缩临界。 */
export const USAGE_WARN_RATIO = 0.75;
export const USAGE_DANGER_RATIO = 0.9;

export type UsageTone = "normal" | "warn" | "danger";

export interface RoleUsageRow {
  role: string;
  contextTokens: number;
  cumulativeTokens: number;
}

export interface ContextUsageView {
  contextTokens: number;
  contextWindow: number;
  ratio: number;
  percent: number;
  tone: UsageTone;
  cumulativeTokens: number;
  roles: RoleUsageRow[];
  /** 对话当前选择的模型（见 `resolveUsageModel`），不是上一次 usage 事件里的模型。 */
  modelKey: string;
  modelName: string;
  /** 后台整理软线 / 同步压缩硬线：用量环与面板进度条上的刻度。 */
  thresholds: CompactThresholds;
  lifetime?: { cumulativeTokens: number; roles: RoleUsageRow[] };
}

function toRows(roleUsage: Record<string, { contextTokens: number; cumulativeTokens: number }>) {
  return Object.entries(roleUsage).map(([role, usage]) => ({
    role,
    contextTokens: usage.contextTokens,
    cumulativeTokens: usage.cumulativeTokens,
  }));
}

/**
 * 用量环与详情面板共用的读数。
 *
 * - 分子取主角色（Lite 是 agent，Complex 是 agent/executor）的最新占用，与面板里那一行同一快照；
 *   新/空对话尚无用量时按 0。
 * - 模型与分母跟随本对话当前选择的模型，换模型后立即生效（口径见 `contextUsageModel`）。
 */
export function useContextUsage(threadId?: string | null): ContextUsageView {
  const usage = useChatStore((s) => (threadId ? s.contextUsageByThread[threadId] : undefined));
  const models = useModelStore((s) => s.models);
  const selectedModelKey = useModelStore((s) => resolveThreadModelKey(s, threadId));
  const current = usage?.currentSegment;
  const isLite = usage?.modeSignature === "agent:lite";

  const roleUsage = current?.roleUsage;
  const contextTokens = primaryContextTokens(usage);
  const { modelKey, modelName, contextWindow } = resolveUsageModel(
    models,
    selectedModelKey,
    current,
  );

  const ratio = contextWindow > 0 ? Math.min(contextTokens / contextWindow, 1) : 0;
  const tone: UsageTone =
    ratio >= USAGE_DANGER_RATIO ? "danger" : ratio >= USAGE_WARN_RATIO ? "warn" : "normal";
  const cumulativeTokens = current?.cumulativeTokens ?? 0;
  const roles = toRows(roleUsage ?? {}).filter(
    ({ role }) => !isLite || (role !== "agent/executor" && !role.startsWith("harness_")),
  );

  const lifetime = usage?.lifetime;
  const hasOlderHistory =
    lifetime &&
    (lifetime.cumulativeTokens !== cumulativeTokens ||
      Object.keys(lifetime.roleUsage ?? {}).some((role) => !(role in (roleUsage ?? {}))));

  return {
    contextTokens,
    contextWindow,
    ratio,
    percent: Math.round(ratio * 100),
    tone,
    cumulativeTokens,
    roles,
    modelKey,
    modelName,
    thresholds: compactThresholds(usage?.modeSignature),
    lifetime: hasOlderHistory
      ? { cumulativeTokens: lifetime.cumulativeTokens, roles: toRows(lifetime.roleUsage ?? {}) }
      : undefined,
  };
}
