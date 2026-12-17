/** 截图相关的系统提醒：快捷键没设上、截图失败。走现有的系统提醒通道。 */
import { tChat } from "../../../i18n/t";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import {
  SCREENSHOT_FAILED_NOTICE_ID,
  SCREENSHOT_FAILED_NOTICE_MS,
  SCREENSHOT_HOTKEY_NOTICE_ID,
  SCREENSHOT_I18N,
} from "./constants";
import { formatHotkey } from "./hotkeyFormat";

/** 常驻、由用户点掉；点提醒本身打开设置弹层改键。 */
export function notifyHotkeyProblem(hotkey: string, openSettings: () => void): void {
  useSystemReminderStore.getState().upsert({
    id: SCREENSHOT_HOTKEY_NOTICE_ID,
    tone: "warning",
    title: tChat(SCREENSHOT_I18N.NOTICE_HOTKEY_TITLE, { hotkey: formatHotkey(hotkey) }),
    message: tChat(SCREENSHOT_I18N.NOTICE_HOTKEY_BODY),
    action: openSettings,
  });
}

export function dismissHotkeyProblem(): void {
  useSystemReminderStore.getState().dismiss(SCREENSHOT_HOTKEY_NOTICE_ID);
}

const FAILED_BODY_KEY: Record<string, string> = {
  [ERROR_CODE.SCREENSHOT_CAPTURE_FAILED]: SCREENSHOT_I18N.NOTICE_CAPTURE_FAILED,
  [ERROR_CODE.SCREENSHOT_OVERLAY_FAILED]: SCREENSHOT_I18N.NOTICE_OVERLAY_FAILED,
};

/** `bodyKey`：调用方已知原因（如落盘失败）时直接给文案键，不按错误码查。 */
export function notifyScreenshotFailed(code: string | null, bodyKey?: string): void {
  const body = bodyKey ?? ((code && FAILED_BODY_KEY[code]) || SCREENSHOT_I18N.NOTICE_FAILED_OTHER);
  useSystemReminderStore.getState().upsert({
    id: SCREENSHOT_FAILED_NOTICE_ID,
    tone: "warning",
    title: tChat(SCREENSHOT_I18N.NOTICE_FAILED_TITLE),
    message: tChat(body),
    autoDismissMs: SCREENSHOT_FAILED_NOTICE_MS,
  });
}
