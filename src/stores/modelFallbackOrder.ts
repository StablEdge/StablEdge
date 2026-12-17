/**
 * 模型下架 / 不可用时的统一回退顺序（对齐稿 v1.1 §3；sidecar `model_failover_hints` 同一顺序）：
 *
 * ① 目录后继 `model_successors` → ② 可见模型里与原模型显示名相同的那一个（去首尾空白、不分大小写，
 * 多个取目录顺序第一个）→ ③ 对话兜底槽 `assignments.agent` → ④ 用户设置的兜底链 → ⑤ 都没有：
 * 不再落目录第一项，由提示让用户自己选。
 *
 * 原模型的显示名依次取：本次目录（还列着但调不通时）→ 上一份目录 → 本机记住的显示名。
 * 纯数据匹配，不写任何供应商名或模型名。
 */
import { isChatCapable, type ChatModel } from "./modelCatalog";
import { rememberedModelName } from "./modelNameMemoryStore";

export interface FallbackOrderInput {
  /** 本次目录。所有候选都必须在里面，且没声明不能对话（P-034）。 */
  models: readonly Pick<ChatModel, "key" | "displayName" | "chatCapable">[];
  /** 后继声明（已核过 to 在 `models` 里，见 `modelCatalogParse`）。 */
  successors: Readonly<Record<string, string>>;
  /** 上一份目录（刷新前内存里那份），取原模型显示名用。 */
  previousModels?: readonly Pick<ChatModel, "key" | "displayName">[];
  /** 对话兜底槽 `assignments.agent`。 */
  agentSlot?: string;
  /** 设置里的兜底链。 */
  fallbackChain?: readonly string[];
}

/** 同名比较口径：去首尾空白、不分大小写。 */
export function normalizeDisplayName(name: string): string {
  return name.trim().toLowerCase();
}

function originalDisplayName(fromKey: string, input: FallbackOrderInput): string {
  const listed = input.models.find((model) => model.key === fromKey)?.displayName;
  const previous = input.previousModels?.find((model) => model.key === fromKey)?.displayName;
  return listed || previous || rememberedModelName(fromKey);
}

/** 目录里与 `fromKey` 原显示名相同的第一个其它模型；没有时为空串。 */
export function sameNameModelKey(fromKey: string, input: FallbackOrderInput): string {
  const wanted = normalizeDisplayName(originalDisplayName(fromKey, input));
  if (!wanted) return "";
  const twin = input.models.find(
    (model) => model.key !== fromKey && normalizeDisplayName(model.displayName) === wanted,
  );
  return twin?.key ?? "";
}

/** 按 ①～④ 排好的候选：去重、去掉 `fromKey`、只留本次目录里能对话的。 */
export function fallbackCandidates(fromKey: string, input: FallbackOrderInput): string[] {
  const visible = new Set(input.models.filter(isChatCapable).map((model) => model.key));
  const ordered = [
    input.successors[fromKey] ?? "",
    sameNameModelKey(fromKey, input),
    (input.agentSlot ?? "").trim(),
    ...(input.fallbackChain ?? []).map((key) => key.trim()),
  ];
  return [...new Set(ordered)].filter((key) => key && key !== fromKey && visible.has(key));
}

/** 回退落点：第一个候选；⑤ 都没有时为空串（调用方保留原 key，让用户选）。 */
export function resolveFallbackLanding(fromKey: string, input: FallbackOrderInput): string {
  return fallbackCandidates(fromKey, input)[0] ?? "";
}
