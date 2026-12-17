/**
 * 输入框截图域（0.4.6，`screenshot_*`）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与 `src-tauri/src/screenshot/codes.rs` 对齐；调用方一律经 `ERROR_CODE.SCREENSHOT_*` 引用。
 * 登记见 `docs/error-codes.md` §96。
 */
export const SCREENSHOT_ERROR = {
  /** 当前平台不支持截图（只有 Windows 图形版有）。 */
  SCREENSHOT_UNSUPPORTED: "SCREENSHOT_UNSUPPORTED",
  /** 快捷键不合规则：没有 Ctrl / Alt / Win、键不在允许范围、写法不对。 */
  SCREENSHOT_HOTKEY_INVALID: "SCREENSHOT_HOTKEY_INVALID",
  /** 快捷键已被其他程序占用。 */
  SCREENSHOT_HOTKEY_CONFLICT: "SCREENSHOT_HOTKEY_CONFLICT",
  /** 系统注册快捷键失败（不是被占用），可重试。 */
  SCREENSHOT_HOTKEY_REGISTER_FAILED: "SCREENSHOT_HOTKEY_REGISTER_FAILED",
  /** 取屏幕画面失败（锁屏、安全桌面、系统调用失败），可重试。 */
  SCREENSHOT_CAPTURE_FAILED: "SCREENSHOT_CAPTURE_FAILED",
  /** 框选窗口建不出来，或没有按时画好首帧，可重试。 */
  SCREENSHOT_OVERLAY_FAILED: "SCREENSHOT_OVERLAY_FAILED",
  /** 会话已结束（迟到的调用），或调用方不是该会话 / 结果的目标窗口。 */
  SCREENSHOT_SESSION_NOT_FOUND: "SCREENSHOT_SESSION_NOT_FOUND",
  /** 提交的结果不是 PNG、尺寸超过所在显示器或超过字节上限。 */
  SCREENSHOT_RESULT_INVALID: "SCREENSHOT_RESULT_INVALID",
  /** 结果已被取走或超时丢弃。 */
  SCREENSHOT_RESULT_GONE: "SCREENSHOT_RESULT_GONE",
} as const;
