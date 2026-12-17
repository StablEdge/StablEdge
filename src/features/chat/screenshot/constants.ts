/** 输入框截图入口（0.4.6，仅 Windows）的具名常量。 */

/** 修饰键的规范顺序，与宿主 accelerator 规范化一致。 */
export const HOTKEY_MODIFIERS = ["Ctrl", "Alt", "Shift", "Win"] as const;
export type HotkeyModifier = (typeof HOTKEY_MODIFIERS)[number];

/** 至少含其中一个才算合法快捷键：只配 Shift 会抢走普通输入。 */
export const HOTKEY_PRIMARY_MODIFIERS: ReadonlySet<HotkeyModifier> = new Set([
  "Ctrl",
  "Alt",
  "Win",
]);

/** 存储里用的分隔符；显示时两边各加一个空格。 */
export const HOTKEY_JOINER = "+";
export const HOTKEY_DISPLAY_JOINER = " + ";
/** 只按住修饰键时，提示还在等主键。 */
export const HOTKEY_PENDING_SUFFIX = "…";
/** 「不用快捷键」在存储里的值。 */
export const HOTKEY_NONE = "";
export const HOTKEY_MAX_FUNCTION_KEY = 24;

/** 系统提醒的 id：同一条提醒反复出现时原地替换。 */
export const SCREENSHOT_HOTKEY_NOTICE_ID = "screenshot-hotkey-conflict";
export const SCREENSHOT_FAILED_NOTICE_ID = "screenshot-failed";
export const SCREENSHOT_FAILED_NOTICE_MS = 6000;

/** 截图附件文件名：`<前缀>-YYYYMMDD-HHmmss.png`，前缀走 i18n。 */
export const SCREENSHOT_FILE_EXT = ".png";
export const SCREENSHOT_MIME = "image/png";

/** 自动发送：等落盘结果的上限，超过就只留在输入框里。 */
export const SCREENSHOT_AUTO_SEND_TIMEOUT_MS = 20_000;
/** 结果到达时没有可用的输入框：先存着，超过这么久还没有输入框就丢弃。 */
export const SCREENSHOT_INBOX_TTL_MS = 60_000;

export const SCREENSHOT_I18N = {
  LABEL: "input.screenshot.label",
  TITLE: "input.screenshot.title",
  TITLE_WITH_HOTKEY: "input.screenshot.titleWithHotkey",
  TITLE_CONFLICT: "input.screenshot.titleConflict",
  SETTINGS: "input.screenshot.settings",
  HOTKEY: "input.screenshot.hotkey",
  HOTKEY_NONE: "input.screenshot.hotkeyNone",
  HOTKEY_RECORDING: "input.screenshot.hotkeyRecording",
  HOTKEY_RECORD_HINT: "input.screenshot.hotkeyRecordHint",
  HOTKEY_CONFLICT: "input.screenshot.hotkeyConflict",
  HOTKEY_INVALID: "input.screenshot.hotkeyInvalid",
  HOTKEY_FAILED: "input.screenshot.hotkeyFailed",
  HIDE_WINDOW: "input.screenshot.hideWindow",
  AUTO_SEND: "input.screenshot.autoSend",
  AUTO_SEND_HINT: "input.screenshot.autoSendHint",
  FOOTER: "input.screenshot.footer",
  SAVE_FAILED: "input.screenshot.saveFailed",
  NOTICE_HOTKEY_TITLE: "input.screenshot.noticeHotkeyTitle",
  NOTICE_HOTKEY_BODY: "input.screenshot.noticeHotkeyBody",
  NOTICE_FAILED_TITLE: "input.screenshot.noticeFailedTitle",
  NOTICE_CAPTURE_FAILED: "input.screenshot.noticeCaptureFailed",
  NOTICE_OVERLAY_FAILED: "input.screenshot.noticeOverlayFailed",
  NOTICE_FAILED_OTHER: "input.screenshot.noticeFailedOther",
  FILE_PREFIX: "input.screenshot.filePrefix",
} as const;
