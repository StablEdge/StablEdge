/**
 * 主壳渲染分支判决（优先级与拆分前严格一致，详见 docs/P7全处理文档.md §5.7）：
 *   startup failure → server readiness / server error → auth →
 *   sidecar lifecycle → config → global folder → onboarding → UI 偏好 → 窗口分流。
 *
 * 所有「还在等」的分支统一成 WAITING，由主壳外层的 `StartupSplashHost` 显示同一个加载画面，
 * 等待状态之间切换时动画不重来，主壳按账号作用域重新挂载也不影响它。
 */
import type { GlobalFolderGateState } from "../../features/global-folder/globalFolderGate";

export const SHELL_VIEW = {
  WAITING: "waiting",
  STARTUP_FAILURE: "startup-failure",
  SERVER_ERROR: "server-error",
  AUTH: "auth",
  SIDECAR_FAILED: "sidecar-failed",
  CONFIG_ERROR: "config-error",
  GLOBAL_FOLDER_ERROR: "global-folder-error",
  GLOBAL_FOLDER_SETUP: "global-folder-setup",
  ONBOARDING: "onboarding",
  READY: "ready",
} as const;
export type ShellView = (typeof SHELL_VIEW)[keyof typeof SHELL_VIEW];

export type ShellViewInput = {
  /** undefined = 启动失败闸门还没有结果。 */
  startupFailure: unknown;
  serverReady: boolean;
  serverError: boolean;
  isAuthenticated: boolean;
  sidecarStatus: string;
  hasConfig: boolean;
  configError: string | null;
  setupCompleted: boolean;
  globalFolderGate: GlobalFolderGateState;
  prefsSettled: boolean;
};

const SIDECAR_UNKNOWN = "unknown";
const SIDECAR_FAILED = "failed";

export function resolveShellView(s: ShellViewInput): ShellView {
  if (s.startupFailure === undefined) return SHELL_VIEW.WAITING;
  if (s.startupFailure) return SHELL_VIEW.STARTUP_FAILURE;
  if (!s.serverReady) return SHELL_VIEW.WAITING;
  if (s.serverError) return SHELL_VIEW.SERVER_ERROR;
  if (!s.isAuthenticated) return SHELL_VIEW.AUTH;
  if (s.sidecarStatus === SIDECAR_UNKNOWN) return SHELL_VIEW.WAITING;
  if (s.sidecarStatus === SIDECAR_FAILED) return SHELL_VIEW.SIDECAR_FAILED;
  // 门禁只看「配置到手了没」，不看 store 的写入态：保存一个开关就卸载整棵 AppLayout
  // 会连带重跑编辑器会话恢复与分屏重建（见 `configStore.loading` / `saving` 说明）。
  if (!s.hasConfig) return s.configError ? SHELL_VIEW.CONFIG_ERROR : SHELL_VIEW.WAITING;
  if (s.globalFolderGate === "loading") return SHELL_VIEW.WAITING;
  if (s.globalFolderGate === "error") return SHELL_VIEW.GLOBAL_FOLDER_ERROR;
  if (s.globalFolderGate === "setup") return SHELL_VIEW.GLOBAL_FOLDER_SETUP;
  if (!s.setupCompleted) return SHELL_VIEW.ONBOARDING;
  if (!s.prefsSettled) return SHELL_VIEW.WAITING;
  return SHELL_VIEW.READY;
}
