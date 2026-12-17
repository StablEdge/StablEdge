/**
 * 列表页「刷新模型列表」的对比（对齐稿 v0.2 §4 第 4 条）：上游新出现的对话模型标「新」可一键加；
 * 上游已没有的已配模型标「上游已没有」，不自动删。按上游模型名（provider_model_name）对比。
 */
import type { MeModel } from "../meCoreTypes";
import { ME_UPSTREAM_MODEL_FIELD } from "./mePresetApi";
import { isChatModel } from "./meDiscoveryText";
import type { MeDiscoveredModel } from "./mePresetTypes";

export interface MeModelDiff {
  added: MeDiscoveredModel[];
  gone: MeModel[];
}

export function upstreamNameOf(model: MeModel): string | null {
  const value = model.config?.[ME_UPSTREAM_MODEL_FIELD];
  return typeof value === "string" && value ? value : null;
}

/** `configured` 只给这个服务商的模型。没有上游名的（语音等）不参与「上游已没有」。 */
export function diffModels(discovered: MeDiscoveredModel[], configured: MeModel[]): MeModelDiff {
  const upstream = new Set(discovered.map((item) => item.id));
  const names = new Set(
    configured.map(upstreamNameOf).filter((name): name is string => Boolean(name)),
  );
  return {
    added: discovered.filter(
      (item) => isChatModel(item) && !item.configured_as && !names.has(item.id),
    ),
    gone: configured.filter((model) => {
      const name = upstreamNameOf(model);
      return name !== null && !upstream.has(name);
    }),
  };
}
