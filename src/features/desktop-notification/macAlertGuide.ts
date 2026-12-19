/**
 * macOS「把通知设为提醒样式」的一次性引导。
 *
 * 常驻（提醒样式）是应用级系统设置：`Info.plist` 只给首次授权时的默认值，用户或系统可能已改成
 * 横幅，横幅几秒就收起，待确认的卡片就容易被错过。宿主没有检测当前样式（UNUserNotificationCenter
 * 迁移 0.4.6 再评估），所以只在本次运行第一次发出待处理通知时提示一次路径；点一下提示就记下，
 * 以后不再出现。不点的话自动收起，本次运行不再提示。Windows 上不出现。
 */
import { i18n } from "../../i18n";
import { isMacHost } from "../../platform/hostPlatform";
import { STORAGE_KEY } from "../../platform/storage";
import { useSystemReminderStore } from "../system-reminders/systemReminderStore";
import { DISPLAY_NAME } from "../../platform/buildFlavor";

export const MAC_ALERT_GUIDE_REMINDER_ID = "desktop-notification:mac-alert-guide";
const MAC_ALERT_GUIDE_AUTO_DISMISS_MS = 30_000;
const DISMISSED_VALUE = "1";

let shownThisRun = false;

function isDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1) === DISMISSED_VALUE;
  } catch {
    return false;
  }
}

function markDismissed(): void {
  try {
    localStorage.setItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1, DISMISSED_VALUE);
  } catch {
    // 存不下只会让下次运行再提示一次。
  }
}

/** 发出待处理（常驻）通知时调用；返回本次是否显示了引导。`isMac` 供测试注入。 */
export function maybeShowMacAlertGuide(isMac: boolean = isMacHost()): boolean {
  if (!isMac || shownThisRun || isDismissed()) return false;
  shownThisRun = true;
  useSystemReminderStore.getState().upsert({
    id: MAC_ALERT_GUIDE_REMINDER_ID,
    tone: "info",
    title: i18n.t("notify.macAlertGuide.title", { ns: "chat" }),
    message: i18n.t("notify.macAlertGuide.message", { ns: "chat", brand: DISPLAY_NAME }),
    autoDismissMs: MAC_ALERT_GUIDE_AUTO_DISMISS_MS,
    action: markDismissed,
  });
  return true;
}

/** 仅测试用：重置「本次运行已提示」。 */
export function resetMacAlertGuideForTest(): void {
  shownThisRun = false;
}
