import { useCallback, useEffect, useRef, useState } from "react";

import { STORAGE_KEY } from "../../platform/storage";
import {
  APP_AUTOMATION_KINDS,
  getSystemPrivacyStatus,
  openSystemPrivacySettings,
  requestSystemPrivacy,
  type SystemPrivacyKind,
  type SystemPrivacyStatus,
} from "../../platform/systemPrivacy";
import {
  useNotificationAuthorization,
  type NotificationAuthorizationController,
} from "../notification-permission";

export interface MacPermissionsController {
  notification: NotificationAuthorizationController;
  /** `null` 表示首次查询还没回来。 */
  privacy: SystemPrivacyStatus | null;
  /** 本会话里点过「请求授权」的项：之后改为引导去系统设置（多数系统框只弹一次）。 */
  requested: ReadonlySet<SystemPrivacyKind>;
  /** 正在等系统框的项（文件夹 / 自动化会等用户作答）。 */
  busy: SystemPrivacyKind | "notification" | "all" | "apps" | null;
  request: (kind: SystemPrivacyKind) => Promise<void>;
  openSettings: (kind: SystemPrivacyKind) => Promise<void>;
  /** 一键授权：依次弹出所有还能弹的系统授权框。 */
  requestAll: () => Promise<void>;
  /** 可选分组「全部申请」：依次申请还没授权的 App 自动化（App 没开时会在后台隐藏启动）。 */
  requestApps: () => Promise<void>;
  refresh: () => Promise<void>;
}

/** 查询接口拿不到结果、只能靠「再请求一次」复查的项（已作答的不会再弹框）。 */
const REQUEST_FLAGS = {
  files: STORAGE_KEY.SE_MAC_PERMISSIONS_FILES_REQUESTED_V1,
  icloud_drive: STORAGE_KEY.SE_MAC_PERMISSIONS_ICLOUD_REQUESTED_V1,
} as const satisfies Partial<Record<SystemPrivacyKind, string>>;

type FlaggedKind = keyof typeof REQUEST_FLAGS;

function isFlagged(kind: SystemPrivacyKind): kind is FlaggedKind {
  return kind in REQUEST_FLAGS;
}

function requestedBefore(kind: FlaggedKind): boolean {
  try {
    return localStorage.getItem(REQUEST_FLAGS[kind]) === "1";
  } catch {
    return false;
  }
}

function markRequested(kind: FlaggedKind): void {
  try {
    localStorage.setItem(REQUEST_FLAGS[kind], "1");
  } catch {
    // 记不下只会让下次打开向导时该项显示为「未确认」。
  }
}

/**
 * 「弹框后会等用户作答」的项排在前面，只发请求就返回的（辅助功能、屏幕录制）放最后：
 * 后两者的系统框会叠在一起，先让前面的逐个答完。
 */
const GRANT_ALL_ORDER: readonly SystemPrivacyKind[] = [
  "files",
  "icloud_drive",
  "automation",
  "accessibility",
  "screen_recording",
];

/**
 * macOS 全量授权状态与操作：通知 + 辅助功能 + 屏幕录制 + 文件夹 + iCloud 云盘 + 自动化（浏览器）
 * + 完全磁盘访问，以及可选的 App 自动化（照片 / 日历 / 提醒事项 / 通讯录 / 备忘录 / 邮件 / 访达）。
 * 窗口重新获得焦点时复查（用户在系统设置里勾选后切回来，界面要跟着变）。
 */
export function useMacPermissions(): MacPermissionsController {
  const notification = useNotificationAuthorization();
  const [privacy, setPrivacy] = useState<SystemPrivacyStatus | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<SystemPrivacyKind>>(new Set());
  const [busy, setBusy] = useState<MacPermissionsController["busy"]>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const next = await getSystemPrivacyStatus();
    if (mounted.current) setPrivacy(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      // 点过文件夹 / iCloud 云盘授权的用户：用请求代替查询复查一次（已作答的不会再弹框），
      // 状态从「未确认」变成真实结果；一次拿全，免得自动弹窗判断先看到「未确认」。
      // 宿主把请求结果记在进程内，最后一次返回的状态已包含前面每一项。
      let next: SystemPrivacyStatus | null = null;
      for (const kind of Object.keys(REQUEST_FLAGS) as FlaggedKind[]) {
        if (requestedBefore(kind)) next = await requestSystemPrivacy(kind);
      }
      next ??= await getSystemPrivacyStatus();
      if (mounted.current) setPrivacy(next);
    })();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const requestOne = useCallback(async (kind: SystemPrivacyKind) => {
    setRequested((prev) => new Set(prev).add(kind));
    if (isFlagged(kind)) markRequested(kind);
    const next = await requestSystemPrivacy(kind);
    if (mounted.current) setPrivacy(next);
    return next;
  }, []);

  const request = useCallback(
    async (kind: SystemPrivacyKind) => {
      setBusy(kind);
      try {
        await requestOne(kind);
      } finally {
        if (mounted.current) setBusy(null);
      }
    },
    [requestOne],
  );

  const openSettings = useCallback(async (kind: SystemPrivacyKind) => {
    await openSystemPrivacySettings(kind);
  }, []);

  const requestAll = useCallback(async () => {
    setBusy("all");
    try {
      if (notification.authorization === "not_determined") await notification.request();
      let current = privacy ?? (await getSystemPrivacyStatus());
      for (const kind of GRANT_ALL_ORDER) {
        const state = current[kind];
        if (state === "granted" || state === "unsupported" || state === "unavailable") continue;
        current = await requestOne(kind);
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [notification, privacy, requestOne]);

  const requestApps = useCallback(async () => {
    setBusy("apps");
    try {
      let current = privacy ?? (await getSystemPrivacyStatus());
      for (const kind of APP_AUTOMATION_KINDS) {
        const state = current[kind];
        if (state === "granted" || state === "unsupported") continue;
        current = await requestOne(kind);
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [privacy, requestOne]);

  return {
    notification,
    privacy,
    requested,
    busy,
    request,
    openSettings,
    requestAll,
    requestApps,
    refresh,
  };
}
