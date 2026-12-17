import { useCallback, useEffect, useRef, useState } from "react";
import { getAppVersionInfo, type AppVersionInfo } from "../../../api/appInfo";
import { openDataDir, resetUiPrefs, type StartupFailure } from "../../../api/diagnostics";
import { copyText } from "../../../components/Chat/messageText";
import { CMD } from "../../../platform/commands";
import { invokeCommand } from "../../../platform/invoke";
import { useLogBundleExport, type LogBundleExport } from "../log-bundle/useLogBundleExport";
import { startupSupportReport } from "./startupFailureCopy";

export type CopyState = "idle" | "copied" | "failed";

/** 「只重置界面偏好」：先就地确认，再执行改名备份，成功后重启。 */
export type ResetState =
  | { phase: "idle" }
  | { phase: "confirm" }
  | { phase: "busy" }
  | { phase: "done"; backupPath: string }
  | { phase: "failed"; error: string };

export interface StartupFailureActions {
  versionInfo: AppVersionInfo | null;
  relaunching: boolean;
  relaunchError: string | null;
  relaunch: () => Promise<void>;
  exitError: string | null;
  exit: () => Promise<void>;
  openDataDirError: string | null;
  openDataDir: () => Promise<void>;
  copyState: CopyState;
  /** 复制给技术支持的纯文本；返回是否复制成功。 */
  copyDetails: () => Promise<boolean>;
  reset: ResetState;
  askReset: () => void;
  cancelReset: () => void;
  confirmReset: () => Promise<void>;
  logBundle: LogBundleExport;
}

function causeText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 启动失败页的全部操作。只调用不依赖 AppState 的命令：
 * `app_version_info` / `app_relaunch` / `app_exit` / `diagnostics_data_dir_open` /
 * `diagnostics_ui_prefs_reset` / `diagnostics_log_bundle_export`。
 * 错误都放进状态由页面就地显示，不弹系统对话框。
 */
export function useStartupFailureActions(failure: StartupFailure): StartupFailureActions {
  const [versionInfo, setVersionInfo] = useState<AppVersionInfo | null>(null);
  const [relaunching, setRelaunching] = useState(false);
  const [relaunchError, setRelaunchError] = useState<string | null>(null);
  const [exitError, setExitError] = useState<string | null>(null);
  const [openDataDirError, setOpenDataDirError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const [reset, setReset] = useState<ResetState>({ phase: "idle" });
  const relaunchingRef = useRef(false);
  const logBundle = useLogBundleExport();

  useEffect(() => {
    let cancelled = false;
    getAppVersionInfo()
      .then((info) => {
        if (!cancelled) setVersionInfo(info);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const relaunch = useCallback(async () => {
    if (relaunchingRef.current) return;
    relaunchingRef.current = true;
    setRelaunching(true);
    setRelaunchError(null);
    try {
      await invokeCommand<void>(CMD.APP_RELAUNCH);
    } catch (error) {
      relaunchingRef.current = false;
      setRelaunching(false);
      setRelaunchError(causeText(error));
    }
  }, []);

  const exit = useCallback(async () => {
    setExitError(null);
    try {
      await invokeCommand<void>(CMD.APP_EXIT);
    } catch (error) {
      setExitError(causeText(error));
    }
  }, []);

  const openDir = useCallback(async () => {
    setOpenDataDirError(null);
    try {
      await openDataDir();
    } catch (error) {
      setOpenDataDirError(causeText(error));
    }
  }, []);

  const copyDetails = useCallback(async () => {
    const ok = await copyText(startupSupportReport(failure, versionInfo?.version ?? null));
    setCopyState(ok ? "copied" : "failed");
    return ok;
  }, [failure, versionInfo]);

  const askReset = useCallback(() => setReset({ phase: "confirm" }), []);
  const cancelReset = useCallback(() => setReset({ phase: "idle" }), []);

  const confirmReset = useCallback(async () => {
    setReset({ phase: "busy" });
    let backupPath: string;
    try {
      backupPath = (await resetUiPrefs()).backupPath;
    } catch (error) {
      setReset({ phase: "failed", error: causeText(error) });
      return;
    }
    setReset({ phase: "done", backupPath });
    await relaunch();
  }, [relaunch]);

  return {
    versionInfo,
    relaunching,
    relaunchError,
    relaunch,
    exitError,
    exit,
    openDataDirError,
    openDataDir: openDir,
    copyState,
    copyDetails,
    reset,
    askReset,
    cancelReset,
    confirmReset,
    logBundle,
  };
}
