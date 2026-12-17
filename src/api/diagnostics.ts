import { CMD } from "../platform/commands";
import { invokeCmd, invokeCommand } from "../platform/invoke";
import type {
  ExitReason,
  ExitRecord,
  LastExitStatus,
  LogBundleResult,
  RendererHeartbeat,
  StorageUpgradeProgress,
  UiPrefsResetResult,
} from "../generated/commands";

export type {
  ExitReason,
  ExitRecord,
  LastExitStatus,
  LogBundleResult,
  RendererHeartbeat,
  StorageUpgradeProgress,
  UiPrefsResetResult,
};

export type DiagnosticTier = "fatal" | "warn";

export interface StartupFailure {
  code: string;
  message: string;
  tier: DiagnosticTier;
  playbook_section: string | null;
  user_action: string;
}

/**
 * **P5 评审深修**：拉取 host 进程的 startup failure 快照。
 *
 * 命中 fatal 时返回 `StartupFailure`；正常启动返回 `null`。本调用本身**不应
 * 抛**——宿主对应命令不依赖 `AppState`，AppState init 失败时仍能正常返回。
 * 调用方应使用 try/catch 兜底，捕获到异常时按"无失败"处理，避免把探测
 * 故障误升格为 fatal。
 */
export async function getStartupFailure(): Promise<StartupFailure | null> {
  return invokeCommand<StartupFailure | null>(CMD.DIAGNOSTICS_STARTUP_FAILURE_GET);
}

/** 启动期数据升级进度；`null` 表示没有进行中的升级，可以正常启动。 */
export async function getStorageUpgradeProgress(): Promise<StorageUpgradeProgress | null> {
  return invokeCommand<StorageUpgradeProgress | null>(CMD.DIAGNOSTICS_STORAGE_UPGRADE_GET);
}

/** 上次会话怎么结束（宿主启动时已判定）。 */
export async function getLastExit(): Promise<LastExitStatus> {
  return invokeCommand<LastExitStatus>(CMD.DIAGNOSTICS_LAST_EXIT_GET);
}

/** 宿主弹保存对话框并写本地日志 zip；用户取消返回 `null`。 */
export async function exportLogBundle(): Promise<LogBundleResult | null> {
  return invokeCommand<LogBundleResult | null>(CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT);
}

/** 工作区窗口前端心跳；宿主超时收不到就记一条 `renderer_stall` 退出原因事件。 */
export async function sendRendererHeartbeat(sample: RendererHeartbeat): Promise<void> {
  await invokeCommand<null>(CMD.DIAGNOSTICS_RENDERER_HEARTBEAT, { sample });
}

/** 启动失败页：用系统文件管理器打开数据目录（宿主自己算路径，不依赖 AppState）。 */
export async function openDataDir(): Promise<void> {
  await invokeCommand<null>(CMD.DIAGNOSTICS_DATA_DIR_OPEN);
}

/**
 * 启动失败页：只重置界面偏好。宿主只在界面偏好升级失败时执行，把 ui_prefs.db 改名备份（不删文件）；
 * 之后由调用方调 `app_relaunch` 重启。
 */
export async function resetUiPrefs(): Promise<UiPrefsResetResult> {
  return invokeCommand<UiPrefsResetResult>(CMD.DIAGNOSTICS_UI_PREFS_RESET);
}

/** 在系统文件管理器里选中写好的日志包。 */
export async function revealLogBundle(path: string): Promise<void> {
  await invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path });
}
