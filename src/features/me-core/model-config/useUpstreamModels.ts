import { useCallback, useEffect, useRef, useState } from "react";
import { listModels } from "../meCoreApi";
import { syncSavedModels } from "./meCapabilitySync";
import { diffModels, type MeModelDiff } from "./meModelDiff";
import { mePresetApi } from "./mePresetApi";
import type { MeDiscoveryError } from "./mePresetTypes";

export type MeUpstreamState =
  | { phase: "loading" }
  | { phase: "failed"; error: MeDiscoveryError }
  | { phase: "ok"; diff: MeModelDiff };

/**
 * 已保存服务商拉一次上游模型列表（「添加模型」打开就拉），和已配的模型对比；
 * 顺手按拉到的结果补已存模型缺的能力字段和服务商价（列表自带的价），补过就让模型目录重读。
 */
export function useUpstreamModels({
  providerId,
  onChanged,
}: {
  providerId: string;
  onChanged: () => void;
}) {
  const [state, setState] = useState<MeUpstreamState>({ phase: "loading" });
  // 父组件可能每次渲染都传新函数；放进 ref，免得带着 load 一起变、反复重拉。
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  // 只让最后一次拉取写状态和回填：两次并发（dev StrictMode 双挂载、加载中点重试）会拿同一个
  // revision 各回填一遍，后一遍撞 409。
  const runRef = useRef(0);

  const load = useCallback(async () => {
    const run = ++runRef.current;
    const stale = () => run !== runRef.current;
    setState({ phase: "loading" });
    try {
      const [result, models] = await Promise.all([
        mePresetApi().discoverModels({ provider_id: providerId }),
        listModels(),
      ]);
      if (stale()) return;
      const mine = models.filter((model) => model.provider_id === providerId);
      if (!result.ok) {
        setState({ phase: "failed", error: result.error });
        return;
      }
      setState({ phase: "ok", diff: diffModels(result.models, mine) });
      const synced = await syncSavedModels(result.models, mine);
      if (synced.length) changedRef.current();
    } catch (reason) {
      if (stale()) return;
      setState({
        phase: "failed",
        error: { code: "", message: reason instanceof Error ? reason.message : String(reason) },
      });
    }
  }, [providerId]);

  useEffect(() => {
    void load();
    return () => {
      runRef.current += 1;
    };
  }, [load]);

  return { state, reload: load };
}
