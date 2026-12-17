import { useCallback, useEffect, useRef, useState } from "react";
import { MeConfigError } from "../meCoreApi";
import {
  ME_DISCOVERY_ERROR,
  type MeDiscoveredModel,
  type MeDiscoveryError,
  type MePreset,
  type MePresetConnection,
} from "./mePresetTypes";
import { discoverDraft, dropDraftKey, trustDraftOrigin, writeDraftKey } from "./mePresetSetup";

export type MeDiscoveryView =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ok"; models: MeDiscoveredModel[]; truncated: boolean }
  | { phase: "failed"; error: MeDiscoveryError }
  /** 核心说这个地址还没被允许：显示「Key 会发往 {origin}」，用户点了才登记。 */
  | { phase: "trust"; origin: string; keyRef: string };

function failureOf(reason: unknown): MeDiscoveryError {
  return {
    code: reason instanceof MeConfigError ? reason.code : "",
    message: reason instanceof Error ? reason.message : String(reason),
  };
}

/**
 * 抽屉里「没保存的服务商」拉模型列表：要带 Key 时先写草稿 Key（同一把只写一次），
 * 晚到的旧结果丢掉；`discard` 在取消添加时删掉草稿 Key。
 */
export function useDraftDiscovery(input: {
  preset: MePreset;
  connection: MePresetConnection;
  baseUrl: string;
  providerId: string;
}) {
  const [view, setView] = useState<MeDiscoveryView>({ phase: "idle" });
  const written = useRef<{ secret: string; keyRef: string } | null>(null);
  const seq = useRef(0);
  const latest = useRef(input);
  latest.current = input;

  const run = useCallback(async (secret: string) => {
    const id = ++seq.current;
    const { preset, connection, baseUrl, providerId } = latest.current;
    setView({ phase: "loading" });
    try {
      const plain = secret.trim();
      let keyRef: string | null = null;
      if (plain) {
        if (written.current?.secret !== plain) {
          written.current = { secret: plain, keyRef: await writeDraftKey(providerId, plain) };
        }
        keyRef = written.current.keyRef;
      }
      const result = await discoverDraft({ preset, connection, baseUrl, keyRef });
      if (id !== seq.current) return;
      if (result.ok) {
        setView({ phase: "ok", models: result.models, truncated: result.truncated ?? false });
        return;
      }
      const origin = result.error.detail?.origin;
      if (result.error.code === ME_DISCOVERY_ERROR.ORIGIN_NOT_TRUSTED && origin && keyRef) {
        setView({ phase: "trust", origin, keyRef });
        return;
      }
      setView({ phase: "failed", error: result.error });
    } catch (reason) {
      if (id === seq.current) setView({ phase: "failed", error: failureOf(reason) });
    }
  }, []);

  const trust = useCallback(
    async (secret: string) => {
      if (view.phase !== "trust") return;
      try {
        await trustDraftOrigin(view.keyRef, view.origin);
      } catch (reason) {
        setView({ phase: "failed", error: failureOf(reason) });
        return;
      }
      await run(secret);
    },
    [run, view],
  );

  const reset = useCallback(() => {
    seq.current += 1;
    setView({ phase: "idle" });
  }, []);

  /** 取消添加：丢掉在途结果并删掉草稿 Key。保存成功后不要调。 */
  const discard = useCallback(() => {
    seq.current += 1;
    if (written.current) void dropDraftKey(latest.current.providerId);
    written.current = null;
  }, []);

  // 卸载后丢掉在途结果（计数器对象本身不变，cleanup 里用别名免得 lint 误报）。
  useEffect(() => {
    const counter = seq;
    return () => {
      counter.current += 1;
    };
  }, []);

  return { view, run, trust, reset, discard };
}
