/**
 * 模型清单刷新后清理 `modelStore` 里已失效的记忆：模型下线、档位不在菜单里的记录都不能带去发请求。
 * 当前模型下架后的落点也在这里算（顺序见 `modelFallbackOrder`）。
 */
import type { ChatModel } from "./modelCatalog";
import {
  reportDelistedThreadModels,
  type ThreadModelFallback,
} from "../features/model-delisting/threadDelistedNotice";
import { resolveFallbackLanding, type FallbackOrderInput } from "./modelFallbackOrder";
import { useModelNameMemoryStore } from "./modelNameMemoryStore";

/**
 * 剔除 `effortByModel` 中已失效的记忆：模型已下线，或所记档位已不在该模型
 * 的 `thinkingEfforts` 菜单内。避免把陈旧/非法 id 当 `reasoning_effort` 发出。
 */
export function pruneEffortByModel(
  current: Record<string, string>,
  models: ChatModel[],
): Record<string, string> {
  const effortsByKey = new Map(models.map((m) => [m.key, m.thinkingEfforts || []]));
  const next: Record<string, string> = {};
  for (const [key, effortId] of Object.entries(current)) {
    const efforts = effortsByKey.get(key);
    if (efforts && efforts.some((e) => e.id === effortId)) {
      next[key] = effortId;
    }
  }
  return next;
}

/** 剔除已下线模型的 thread 记录：让这些 thread 回退到默认值，而不是带着失效 key 发请求。 */
export function pruneModelByThread(
  current: Record<string, string>,
  models: ChatModel[],
): Record<string, string> {
  return pruneModelByThreadWithReport(current, models).next;
}

/** 同 {@link pruneModelByThread}，另外报出被剔掉的记录（threadId → 原 key），给对话里的下架提示用。 */
export function pruneModelByThreadWithReport(
  current: Record<string, string>,
  models: ChatModel[],
): { next: Record<string, string>; removed: Record<string, string> } {
  const keys = new Set(models.map((m) => m.key));
  const next: Record<string, string> = {};
  const removed: Record<string, string> = {};
  for (const [threadId, key] of Object.entries(current)) {
    if (keys.has(key)) next[threadId] = key;
    else removed[threadId] = key;
  }
  return { next, removed };
}

/**
 * 「最近使用」默认值在新目录下的取值。
 *
 * - 还在目录里：不动；
 * - 从没选过（空）：对话兜底模型，没有就取目录第一项（这不是下架，只是给个默认值）；
 * - 已下架：按统一回退顺序落位；都没有时保留原 key（选择器显示「已下架」行，提示让用户选）。
 */
export function resolveDelistedFallback(
  selectedModelKey: string,
  input: FallbackOrderInput,
): string {
  const current = selectedModelKey.trim();
  if (input.models.some((model) => model.key === current)) return current;
  if (!current) {
    const slot = (input.agentSlot ?? "").trim();
    const listed = input.models.some((model) => model.key === slot);
    return listed ? slot : (input.models[0]?.key ?? "");
  }
  return resolveFallbackLanding(current, input) || current;
}

interface ModelMemory {
  /** 刷新前的目录（取原模型显示名用）。 */
  models: ChatModel[];
  selectedModelKey: string;
  modelByThread: Record<string, string>;
  effortByModel: Record<string, string>;
  assignments: { agent: string };
  fallbackModels: string[];
}

/**
 * 钉在已下架模型上的对话：按统一回退顺序改钉到落点并报 `{from, to}`；没有落点时保留原 key，
 * 报 `{from, to: ""}`（提示「请换一个」）——但只在它刚从目录里消失时报一次（上一份目录还列着它，
 * 或本进程还没有上一份目录），免得用户关掉以后每次目录刷新又冒出来。
 */
export function relocateThreadModels(
  current: Record<string, string>,
  input: FallbackOrderInput,
): { next: Record<string, string>; reported: Record<string, ThreadModelFallback> } {
  const keys = new Set(input.models.map((m) => m.key));
  const previous = input.previousModels ?? [];
  const justDelisted = (key: string) =>
    previous.length === 0 || previous.some((model) => model.key === key);
  const next: Record<string, string> = {};
  const reported: Record<string, ThreadModelFallback> = {};
  for (const [threadId, key] of Object.entries(current)) {
    if (keys.has(key)) {
      next[threadId] = key;
      continue;
    }
    const landing = resolveFallbackLanding(key, input);
    next[threadId] = landing || key;
    if (landing || justDelisted(key)) reported[threadId] = { from: key, to: landing };
  }
  return { next, reported };
}

/**
 * 目录刷新成功后整理记忆：「最近使用」与钉在下架模型上的对话按后继 → 同名 → 对话兜底模型 →
 * 兜底链落位，都没有时保留原 key 并提示用户选；顺带记住这份目录的显示名。
 */
export function refreshModelMemory(
  prev: ModelMemory,
  models: ChatModel[],
  successors: Record<string, string> = {},
) {
  const input: FallbackOrderInput = {
    models,
    successors,
    previousModels: prev.models,
    agentSlot: prev.assignments.agent,
    fallbackChain: prev.fallbackModels,
  };
  const selectedModelKey = resolveDelistedFallback(prev.selectedModelKey, input);
  const threads = relocateThreadModels(prev.modelByThread, input);
  reportDelistedThreadModels(
    threads.reported,
    prev.selectedModelKey,
    selectedModelKey,
    models,
    prev.models,
  );
  useModelNameMemoryStore.getState().remember(models);
  return {
    selectedModelKey,
    modelByThread: threads.next,
    effortByModel: pruneEffortByModel(prev.effortByModel, models),
  };
}
