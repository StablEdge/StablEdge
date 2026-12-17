/**
 * 智能应用控制（Smart App Control，SAC）相关错误码。
 * 真源 `src-tauri/src/sac/codes.rs`（sidecar 侧 `python/app/runtime/sac.py`），登记见 `docs/error-codes.md` §61。
 */
export const SAC_ERROR = {
  /** 终端输出里识别到现装的扩展模块被拦（sidecar 追加在工具结果里）。 */
  MODULE_BLOCKED: "SAC_MODULE_BLOCKED",
  /** SAC 开着，插件声明的 AI 运行时拒绝安装（`plugin_ai_runtime_invoke` 的 `runtime.install`）。 */
  RUNTIME_INSTALL_BLOCKED: "SAC_RUNTIME_INSTALL_BLOCKED",
} as const;
