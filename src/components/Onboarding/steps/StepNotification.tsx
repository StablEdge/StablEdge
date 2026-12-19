import {
  NotificationPermissionPanel,
  useNotificationAuthorization,
} from "../../../features/notification-permission";

/**
 * 初始化向导的通知授权步骤。
 *
 * 放在向导里而不是等第一条通知要发时才问：macOS 的系统授权框一辈子只弹一次，
 * 得在用户有上下文（刚看完"这个应用会在任务完成时提醒我"）的时候用掉那一次机会。
 *
 * 文案与面板和设置页、老用户弹窗共用，见 `features/notification-permission`。
 */
export function StepNotification() {
  const controller = useNotificationAuthorization();
  return <NotificationPermissionPanel controller={controller} />;
}
