/**
 * diagnostics 域（P5 可观测性：启动失败探测、日志打包、启动失败页自救）错误码，由 `errorCodes.ts`
 * 展开进 `ERROR_CODE`。宿主常量在 `src-tauri/src/diag/codes.rs`；调用方一律经
 * `ERROR_CODE.DIAGNOSTICS_*` / `ERROR_CODE.DIAG_BUNDLE_*` 引用。登记见 `docs/error-codes.md`。
 */
export const DIAGNOSTICS_ERROR = {
  /** 前端本地状态码：启动失败探测 IPC 自身失败时由 `useStartupFailureGate` 合成，
   *  保持启动阻断并提供重启入口；不代表被诊断对象失败。 */
  DIAGNOSTICS_OP_FAILED: "DIAGNOSTICS_OP_FAILED",
  DIAG_BUNDLE_DIALOG_FAILED: "DIAG_BUNDLE_DIALOG_FAILED",
  DIAG_BUNDLE_WRITE_FAILED: "DIAG_BUNDLE_WRITE_FAILED",
  /** 启动失败页「打开数据目录」失败（目录不存在或文件管理器没能启动）。 */
  DIAGNOSTICS_DATA_DIR_OPEN_FAILED: "DIAGNOSTICS_DATA_DIR_OPEN_FAILED",
  /** 「只重置界面偏好」被拒：不是界面偏好升级失败，或宿主没记下 ui_prefs.db 位置。 */
  DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED: "DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED",
  /** 「只重置界面偏好」改名备份失败（文件被占用、无权限等）。 */
  DIAGNOSTICS_UI_PREFS_RESET_FAILED: "DIAGNOSTICS_UI_PREFS_RESET_FAILED",
} as const;
