import { useCallback, useRef, useState } from "react";
import { listKeys, testKey } from "../meCoreApi";
import type { MeTestResult } from "../meCoreTypes";
import { keyLabel } from "../meKeyPoolOps";
import { testFailure } from "../meProviderStatus";

/** 一把 Key 测这个模型的结果；`n` 是这把 Key 在全部 Key 里的序号（界面写「Key n」）。 */
export interface MeKeyModelResult {
  keyRef: string;
  n: number | null;
  result: MeTestResult;
}

export type MeModelTest =
  | { phase: "running" }
  | { phase: "done"; results: MeKeyModelResult[] }
  /** 有 Key 但都停用了。 */
  | { phase: "noEnabledKey" };

/**
 * 模型行上的「测试」（inline-v4）：每把已启用的 Key 各测一次这个模型，结果按 Key 列在行下面。
 * 再点一次收起。单模型测试失败不改 Key 状态由 MH 保证（b7e2fa7）。
 */
export function useModelTests(providerId: string) {
  const [tests, setTests] = useState<Record<string, MeModelTest>>({});
  const runRef = useRef<Record<string, number>>({});

  const toggle = useCallback(
    async (modelId: string) => {
      const current = tests[modelId];
      if (current?.phase === "running") return;
      if (current) {
        runRef.current[modelId] = (runRef.current[modelId] ?? 0) + 1;
        setTests(({ [modelId]: _dropped, ...rest }) => rest);
        return;
      }
      const run = (runRef.current[modelId] ?? 0) + 1;
      runRef.current[modelId] = run;
      const put = (value: MeModelTest) => {
        if (runRef.current[modelId] === run) setTests((prev) => ({ ...prev, [modelId]: value }));
      };
      put({ phase: "running" });
      try {
        const keys = await listKeys(providerId);
        const enabled = keys
          .map((key, index) => ({ key, n: keyLabel(key).slot ? index + 1 : null }))
          .filter((item) => item.key.enabled);
        if (!enabled.length) return put({ phase: "noEnabledKey" });
        const results = await Promise.all(
          enabled.map(async ({ key, n }) => ({
            keyRef: key.key_ref,
            n,
            result: await testKey(providerId, key.key_ref, modelId).catch(testFailure),
          })),
        );
        put({ phase: "done", results });
      } catch (reason) {
        put({ phase: "done", results: [{ keyRef: "", n: null, result: testFailure(reason) }] });
      }
    },
    [providerId, tests],
  );

  return { tests, toggle };
}
