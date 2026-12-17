/**
 * 哪些系统提醒可以「转成任务」：按提醒 id 前缀白名单。
 *
 * 只放「出了问题、可能要人跟进」的提醒；更新可用（`desktop-update`）这类纯信息提醒不给入口。
 */
import { WITHDRAW_FAILED_REMINDER_ID_PREFIX } from "../../stores/chatActions/turnWithdrawal";
import { OPEN_WITH_TOAST_ID_PREFIX } from "../open-with/openWithConstants";

// 取值放进函数：提醒栏与对话 store 之间有导入环，模块加载时就读常量可能读到未初始化的绑定。
export function issueConvertibleReminderPrefixes(): readonly string[] {
  return [WITHDRAW_FAILED_REMINDER_ID_PREFIX, OPEN_WITH_TOAST_ID_PREFIX];
}

export function isConvertibleReminder(reminderId: string): boolean {
  return issueConvertibleReminderPrefixes().some((prefix) => reminderId.startsWith(prefix));
}
