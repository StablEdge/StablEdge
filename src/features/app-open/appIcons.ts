/**
 * 右键菜单里"在哪里打开"的真实图标来源。
 *
 * - 应用自身：`APP_ICON_URL`（与窗口 favicon 同一份品牌图）。
 * - 某个文件 / 文件夹关联的默认程序：`usePathIcon`，宿主用 shell 取该路径的图标。
 * - 默认浏览器：`useSystemBrowser`（见 `systemBrowser.ts`）。
 *
 * 路径图标按 path 缓存：同一文件反复右键只请求一次；取不到时缓存 `null`，菜单回退
 * 到通用图标，不会每次都重试。
 */
import { useEffect } from "react";
import { create } from "zustand";
import appIconUrl from "../../assets/app-icon.svg";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

/** StablEdge 自身图标（与窗口 favicon 同一份品牌图），用于「在 StablEdge 中打开」。 */
export const APP_ICON_URL = appIconUrl;

/** 系统自带程序的图标种类；值与宿主 `SYSTEM_APP_*` 一致。 */
export const SYSTEM_APP_ICON_KIND = {
  EXPLORER: "explorer",
  TERMINAL: "terminal",
} as const;

export type SystemAppIconKind = (typeof SYSTEM_APP_ICON_KIND)[keyof typeof SYSTEM_APP_ICON_KIND];

interface PathIconState {
  /** path → data URL；`null` 表示已查过但取不到。 */
  icons: Record<string, string | null>;
}

export const usePathIconStore = create<PathIconState>(() => ({ icons: {} }));

const pending = new Set<string>();

/** 取某个本地路径的图标；已有结果（含失败）时不再请求。 */
export function loadPathIcon(path: string): void {
  const { icons } = usePathIconStore.getState();
  if (path in icons || pending.has(path)) return;
  pending.add(path);
  invokeCmd(CMD.FS_PATH_ICON, { path })
    .then((icon) => {
      usePathIconStore.setState((state) => ({
        icons: { ...state.icons, [path]: icon },
      }));
    })
    .catch((error: unknown) => {
      usePathIconStore.setState((state) => ({ icons: { ...state.icons, [path]: null } }));
      logger.warn("fs_path_icon failed:", error);
    })
    .finally(() => {
      pending.delete(path);
    });
}

/** 读路径图标；挂载时按需拉取一次。 */
export function usePathIcon(path: string | null | undefined): string | null {
  const icon = usePathIconStore((state) => (path ? state.icons[path] : null)) ?? null;
  useEffect(() => {
    if (path) loadPathIcon(path);
  }, [path]);
  return icon;
}

interface SystemAppIconState {
  icons: Partial<Record<SystemAppIconKind, string | null>>;
}

export const useSystemAppIconStore = create<SystemAppIconState>(() => ({ icons: {} }));

const pendingSystemApps = new Set<SystemAppIconKind>();

/** 取系统自带程序（资源管理器 / 终端）的图标；系统程序不会变，进程内只取一次。 */
export function loadSystemAppIcon(kind: SystemAppIconKind): void {
  const { icons } = useSystemAppIconStore.getState();
  if (kind in icons || pendingSystemApps.has(kind)) return;
  pendingSystemApps.add(kind);
  invokeCmd(CMD.FS_SYSTEM_APP_ICON, { kind })
    .then((icon) => {
      useSystemAppIconStore.setState((state) => ({
        icons: { ...state.icons, [kind]: icon },
      }));
    })
    .catch((error: unknown) => {
      useSystemAppIconStore.setState((state) => ({ icons: { ...state.icons, [kind]: null } }));
      logger.warn("fs_system_app_icon failed:", error);
    })
    .finally(() => {
      pendingSystemApps.delete(kind);
    });
}

export function useSystemAppIcon(kind: SystemAppIconKind): string | null {
  const icon = useSystemAppIconStore((state) => state.icons[kind]) ?? null;
  useEffect(() => {
    loadSystemAppIcon(kind);
  }, [kind]);
  return icon;
}

/** 仅供单测：清空路径 / 系统程序图标缓存与进行中标记。 */
export function __resetPathIconsForTests(): void {
  pending.clear();
  pendingSystemApps.clear();
  usePathIconStore.setState({ icons: {} });
  useSystemAppIconStore.setState({ icons: {} });
}
