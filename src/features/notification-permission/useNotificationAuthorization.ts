import { useCallback, useEffect, useState } from "react";

import {
  getNotificationAuthorization,
  openNotificationSettings,
  requestNotificationAuthorization,
  type NotificationAuthorization,
} from "../../platform/notification";
import { logger } from "../../platform/log";

export interface NotificationAuthorizationController {
  /** 系统授权状态；`null` 表示尚未查到（首次查询未回来）。 */
  authorization: NotificationAuthorization | null;
  /** 系统授权框正在等用户响应。 */
  requesting: boolean;
  /** 弹系统授权框并等用户响应；已 `denied` 的会原样返回。 */
  request: () => Promise<NotificationAuthorization>;
  /** 打开系统的通知设置面板。 */
  openSettings: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * 系统通知授权状态与操作。
 *
 * 窗口重新获得焦点时自动复查：用户从系统设置里改完开关切回来，界面得跟着变，
 * 否则那张「通知没开」的卡片会一直挂着，让人以为没生效。
 */
export function useNotificationAuthorization(): NotificationAuthorizationController {
  const [authorization, setAuthorization] = useState<NotificationAuthorization | null>(null);
  const [requesting, setRequesting] = useState(false);

  const refresh = useCallback(async () => {
    setAuthorization(await getNotificationAuthorization());
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const request = useCallback(async () => {
    setRequesting(true);
    try {
      const next = await requestNotificationAuthorization();
      setAuthorization(next);
      return next;
    } finally {
      setRequesting(false);
    }
  }, []);

  const openSettings = useCallback(async () => {
    try {
      await openNotificationSettings();
    } catch (e) {
      logger.warn("open notification settings failed:", e);
    }
  }, []);

  return { authorization, requesting, request, openSettings, refresh };
}
