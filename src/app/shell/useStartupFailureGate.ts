import { useEffect, useState } from "react";
import { getStartupFailure, type StartupFailure } from "../../api/diagnostics";
import { ERROR_CODE } from "../../platform/errorCodes";
import { logger } from "../../platform/log";

/**
 * 启动期 failure 探测 hook（P7-7 PR-C 拆分自 `AppShell.tsx`）。
 *
 * **三态语义**（不可省略，渲染优先级依赖）：
 *   - `undefined`：尚未拉到，所有依赖 AppState 的副作用都先按住；
 *   - `null`：宿主报告启动正常，进入正常路径；
 *   - `StartupFailure`：宿主在 setup 阶段记录了 fatal，前端切换到失败页，
 *     不再触发 sidecar lifecycle / config load 等会落空的 invoke。
 *
 * 探测失败说明 IPC 链路不可用，必须保持 fail-closed；否则会错误启动所有依赖
 * `AppState` 的副作用并掩盖真实的 Host setup failure。
 */
export function useStartupFailureGate(): StartupFailure | null | undefined {
  const [startupFailure, setStartupFailure] = useState<StartupFailure | null | undefined>(
    undefined,
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const failure = await getStartupFailure();
        if (cancelled) return;
        setStartupFailure(failure);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        logger.error("[startup] failure probe failed; keeping startup blocked", err);
        setStartupFailure({
          code: ERROR_CODE.DIAGNOSTICS_OP_FAILED,
          message,
          tier: "fatal",
          playbook_section: "data-lifecycle.md §6",
          user_action: "Restart the app. If the problem persists, export the startup logs.",
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return startupFailure;
}
