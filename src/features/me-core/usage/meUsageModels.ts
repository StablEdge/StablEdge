import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { readableModelName } from "../../../components/Chat/modelCascaderGroups";
import { logger } from "../../../platform/log";
import { listModels, listProviders } from "../meCoreApi";
import { meModelRowNames } from "../meModelAttrs";
import type { MeUsageGroup } from "./meUsageApi";
import {
  hasUsageCalls,
  subtractUsageMetrics,
  sumUsageMetrics,
  usageMetricsWithin,
  usageAmountRank,
  usageMetricsOf,
  type MeUsageMetrics,
} from "./meUsageMetrics";

/**
 * 一个模型在一天（或近一年）里的用量。只失败过的模型也列（Q-555：调用列写「失败 N」）。
 * `recordedName` 是 MH 写入时记下的显示名（`display_name`），删掉的模型靠它显示名字。
 */
export interface MeUsageModel extends MeUsageMetrics {
  modelId: string;
  recordedName: string | null;
  /** 不是模型行，是按用途单列的一行（现在只有记忆整理）。 */
  purpose?: typeof ME_USAGE_PURPOSE_MEMORY;
}

/** 记忆整理的用途（MH 用量行的 `purpose`）：用量表里单列一行「记忆整理」（Q-558，用户 12-15 定）。 */
export const ME_USAGE_PURPOSE_MEMORY = "memory_maintenance";
/** 这一行的键：`#` 不是 MH model_id 允许的字符，不会和真模型撞。 */
export const ME_USAGE_MEMORY_ROW_ID = `#${ME_USAGE_PURPOSE_MEMORY}`;

/** 按金额从大到小；金额相同按 tokens，再按调用数。 */
export function sortUsageModels(list: MeUsageModel[]): MeUsageModel[] {
  return list.sort(
    (a, b) => usageAmountRank(b) - usageAmountRank(a) || b.tokens - a.tokens || b.calls - a.calls,
  );
}

const dayModelKey = (group: MeUsageGroup) => `${group.key.day}\n${group.key.model}`;

/**
 * `group_by=day,model` 的组 → 每天的模型列表（排好序）。一次调用都没有的组不列。
 * `memoryGroups` 是同样分组、只算记忆整理的那一份：从各模型行里扣掉，每天合成一行「记忆整理」，总数不变。
 */
export function usageModelsByDay(
  groups: readonly MeUsageGroup[],
  memoryGroups: readonly MeUsageGroup[] = [],
): Map<string, MeUsageModel[]> {
  const memory = new Map(memoryGroups.map((group) => [dayModelKey(group), usageMetricsOf(group)]));
  const memoryByDay = new Map<string, MeUsageMetrics[]>();
  const byDay = new Map<string, MeUsageModel[]>();
  for (const group of groups) {
    const day = group.key.day;
    const modelId = group.key.model;
    if (!day || !modelId) continue;
    let metrics = usageMetricsOf(group);
    const part = memory.get(dayModelKey(group));
    // 放不下（两次查询之间又有调用）就不拆，这部分留在模型行里，合计不变。
    if (part && usageMetricsWithin(part, metrics)) {
      metrics = subtractUsageMetrics(metrics, part);
      memoryByDay.set(day, [...(memoryByDay.get(day) ?? []), part]);
    }
    if (!hasUsageCalls(metrics)) continue;
    const list = byDay.get(day) ?? [];
    list.push({ ...metrics, modelId, recordedName: group.display_name || null });
    byDay.set(day, list);
  }
  for (const [day, parts] of memoryByDay) {
    const metrics = sumUsageMetrics(parts);
    if (!hasUsageCalls(metrics)) continue;
    const row: MeUsageModel = {
      ...metrics,
      modelId: ME_USAGE_MEMORY_ROW_ID,
      recordedName: null,
      purpose: ME_USAGE_PURPOSE_MEMORY,
    };
    byDay.set(day, [...(byDay.get(day) ?? []), row]);
  }
  for (const list of byDay.values()) sortUsageModels(list);
  return byDay;
}

/** 按模型累计（近一年）：同一个 model_id 跨天相加；名字取最近一天记下的。 */
export function usageModelsTotal(
  byDay: ReadonlyMap<string, readonly MeUsageModel[]>,
): MeUsageModel[] {
  const days = [...byDay.keys()].sort();
  const byModel = new Map<string, MeUsageModel[]>();
  for (const day of days) {
    for (const model of byDay.get(day) ?? []) {
      byModel.set(model.modelId, [...(byModel.get(model.modelId) ?? []), model]);
    }
  }
  const list: MeUsageModel[] = [];
  for (const [modelId, entries] of byModel) {
    const recordedName =
      [...entries].reverse().find((entry) => entry.recordedName)?.recordedName ?? null;
    const purpose = entries[0].purpose;
    list.push({
      ...sumUsageMetrics(entries),
      modelId,
      recordedName,
      ...(purpose ? { purpose } : {}),
    });
  }
  return sortUsageModels(list);
}

/** 这一组只有未定价的调用：写「未定价」，不写 0。 */
export function isUnpricedOnly(model: Pick<MeUsageMetrics, "amounts" | "unpriced">): boolean {
  return model.amounts.length === 0 && model.unpriced > 0;
}

// ---- 模型显示名：和选模型下拉同一个来源（模型目录 `GET /v1/config/models`）。----

interface NameState {
  names: ReadonlyMap<string, string>;
  /** model_id → 服务商名：两行同名时用来区分。 */
  providers?: ReadonlyMap<string, string>;
  /** 目录至少读到过一次；没读到时不标「已删除」，免得整表误标。 */
  loaded: boolean;
}

let state: NameState = { names: new Map(), loaded: false };
let loading = false;
const listeners = new Set<() => void>();

/** 重新读一次模型目录（弹层打开、卡片首次挂载时）。 */
export async function loadMeUsageModelNames(): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    const [models, providers] = await Promise.all([listModels(), listProviders()]);
    const providerNames = new Map(providers.map((provider) => [provider.id, provider.name]));
    state = {
      names: new Map(models.map((model) => [model.model_id, meModelRowNames(model).title])),
      providers: new Map(
        models.flatMap((model) => {
          const name = providerNames.get(model.provider_id);
          return name ? [[model.model_id, name] as const] : [];
        }),
      ),
      loaded: true,
    };
    listeners.forEach((listener) => listener());
  } catch (reason) {
    logger.warn("[me-usage] load model names failed", { error: reason });
  } finally {
    loading = false;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export interface MeUsageModelLabel {
  name: string;
  /** 当前配置里已经没有这个模型：名字后面标灰字「已删除」。 */
  deleted: boolean;
  /** 和表里别的行同名时，名字后面的灰字：服务商名，不知道时用 model_id。 */
  hint: string | null;
}

/**
 * MH 记下的名字：模型没写 display_name 时 MH 记的是上游名（MH e7022c2）。
 * 不带空格的当作 API 名，按下拉同一套规则排成可读的名字（`claude-fable-5-2` → Claude Fable 5.2）。
 */
function readableRecordedName(name: string | null): string | null {
  if (!name) return null;
  return /\s/.test(name.trim()) ? name : readableModelName(name.trim());
}

type LabelSource = Pick<MeUsageModel, "modelId" | "recordedName" | "purpose">;

/** 名字：当前配置里的显示名 → MH 记下的历史显示名 → model_id；记忆整理那行用 `memoryName`。 */
export function usageModelLabel(
  model: LabelSource,
  current: NameState,
  memoryName = ME_USAGE_PURPOSE_MEMORY,
): MeUsageModelLabel {
  if (model.purpose === ME_USAGE_PURPOSE_MEMORY)
    return { name: memoryName, deleted: false, hint: null };
  const configured = current.names.get(model.modelId);
  return {
    name: configured ?? readableRecordedName(model.recordedName) ?? model.modelId,
    deleted: current.loaded && configured === undefined,
    hint: null,
  };
}

/** 一张表的名字：同名的几行在名字后面加服务商名（不知道时用 model_id）区分。 */
export function usageModelLabels(
  models: readonly LabelSource[],
  current: NameState,
  memoryName?: string,
): MeUsageModelLabel[] {
  const labels = models.map((model) => usageModelLabel(model, current, memoryName));
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label.name, (counts.get(label.name) ?? 0) + 1);
  return labels.map((label, index) => {
    if ((counts.get(label.name) ?? 0) < 2) return label;
    const modelId = models[index].modelId;
    return { ...label, hint: current.providers?.get(modelId) ?? modelId };
  });
}

/** 给用量表用的取名函数；挂载时重读一次目录（刚删或刚改名的模型马上对得上）。 */
export function useMeUsageModelLabels(): (models: readonly MeUsageModel[]) => MeUsageModelLabel[] {
  const { t } = useTranslation("shell");
  const memoryName = t("meUsage.memoryMaintenance");
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    void loadMeUsageModelNames();
  }, []);
  return useCallback(
    (models: readonly MeUsageModel[]) => usageModelLabels(models, current, memoryName),
    [current, memoryName],
  );
}
