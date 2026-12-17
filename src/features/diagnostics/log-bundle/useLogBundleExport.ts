import { useCallback, useEffect, useRef, useState } from "react";
import { exportLogBundle, revealLogBundle, type LogBundleResult } from "../../../api/diagnostics";
import { logger } from "../../../platform/log";

export type LogBundleExportState =
  | { status: "idle" }
  | { status: "busy" }
  | { status: "saved"; result: LogBundleResult }
  | { status: "failed"; error: string };

export interface LogBundleExport {
  state: LogBundleExportState;
  /** 弹保存对话框并写日志包；用户取消时回到 idle。 */
  run: () => Promise<void>;
  /** 在文件管理器里选中已保存的日志包。 */
  reveal: (path: string) => Promise<void>;
  dismiss: () => void;
}

const IDLE: LogBundleExportState = { status: "idle" };

function causeText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** 「打包日志」按钮的状态机：错误条与设置 › 诊断共用。 */
export function useLogBundleExport(): LogBundleExport {
  const [state, setState] = useState<LogBundleExportState>(IDLE);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const update = useCallback((next: LogBundleExportState) => {
    if (mountedRef.current) setState(next);
  }, []);

  const run = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    update({ status: "busy" });
    try {
      const result = await exportLogBundle();
      update(result ? { status: "saved", result } : IDLE);
    } catch (cause) {
      logger.warn("[diagnostics] 打包日志失败", cause);
      update({ status: "failed", error: causeText(cause) });
    } finally {
      busyRef.current = false;
    }
  }, [update]);

  const reveal = useCallback(async (path: string) => {
    try {
      await revealLogBundle(path);
    } catch (cause) {
      logger.warn("[diagnostics] 打开日志包所在位置失败", cause);
    }
  }, []);

  const dismiss = useCallback(() => update(IDLE), [update]);

  return { state, run, reveal, dismiss };
}
