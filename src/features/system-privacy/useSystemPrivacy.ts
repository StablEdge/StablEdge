import { useCallback, useEffect, useState } from "react";

import {
  getSystemPrivacyStatus,
  openSystemPrivacySettings,
  requestSystemPrivacy,
  type SystemPrivacyKind,
  type SystemPrivacyStatus,
} from "../../platform/systemPrivacy";

export interface SystemPrivacyController {
  /** `null` 表示首次查询还没回来。 */
  status: SystemPrivacyStatus | null;
  /** 本会话里点过「请求授权」的项：之后改为引导去系统设置（屏幕录制只弹一次框）。 */
  requested: ReadonlySet<SystemPrivacyKind>;
  request: (kind: SystemPrivacyKind) => Promise<void>;
  openSettings: (kind: SystemPrivacyKind) => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * 辅助功能 / 屏幕录制授权状态。窗口重新获得焦点时复查：用户在系统设置里勾选后
 * 切回来，界面要跟着变。
 */
export function useSystemPrivacy(): SystemPrivacyController {
  const [status, setStatus] = useState<SystemPrivacyStatus | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<SystemPrivacyKind>>(new Set());

  const refresh = useCallback(async () => {
    setStatus(await getSystemPrivacyStatus());
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const request = useCallback(async (kind: SystemPrivacyKind) => {
    setRequested((prev) => new Set(prev).add(kind));
    // 只发请求，不自动打开设置：系统框弹出时本窗口不会失焦，也拿不到「是否弹了框」，
    // 自动打开会抢在系统框之前。请求过后按钮改为「打开系统设置」，由用户决定。
    setStatus(await requestSystemPrivacy(kind));
  }, []);

  const openSettings = useCallback(async (kind: SystemPrivacyKind) => {
    await openSystemPrivacySettings(kind);
  }, []);

  return { status, requested, request, openSettings, refresh };
}
