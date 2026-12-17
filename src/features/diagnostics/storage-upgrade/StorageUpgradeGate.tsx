import { useEffect, useState, type ReactNode } from "react";
import { getStorageUpgradeProgress, type StorageUpgradeProgress } from "../../../api/diagnostics";
import { logger } from "../../../platform/log";
import { SPLASH_DEMAND, useSplashDemand } from "../../startup-splash/splashDemand";
import { StorageUpgradePage } from "./StorageUpgradePage";

export const STORAGE_UPGRADE_POLL_MS = 250;

/**
 * 启动期数据升级闸门。
 *
 * 有库要做数据转换时，Host 在后台线程初始化 `AppState`，期间 state 尚未注册；本闸门挂在
 * `AppShell` 外层，升级结束（进度返回 `null`）前只渲染升级页，`AppShell` 里任何依赖
 * AppState 的调用都不会发出。探测本身失败时放行，交给 `useStartupFailureGate` 处理。
 *
 * 第一次探测返回前和「准备中」阶段是启动 / 刷新的整页等待：只铺窗口底色，登记加载画面，
 * 与主壳的等待是同一个画面（见 `splashDemand`）。以前这里是个转圈，Ctrl+R 时会闪一下。
 */
export function StorageUpgradeGate({ children }: { children: ReactNode }) {
  const [progress, setProgress] = useState<StorageUpgradeProgress | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let next: StorageUpgradeProgress | null;
      try {
        next = await getStorageUpgradeProgress();
      } catch (error) {
        logger.warn("[startup] storage upgrade probe failed; continuing startup", error);
        next = null;
      }
      if (cancelled) return;
      setProgress(next);
      if (next) timer = setTimeout(() => void poll(), STORAGE_UPGRADE_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const waiting = progress === undefined || progress?.phase === "preparing";
  useSplashDemand(SPLASH_DEMAND.STORAGE, waiting);

  if (waiting) return <div className="min-h-screen bg-app" />;
  if (progress) return <StorageUpgradePage progress={progress} />;
  return <>{children}</>;
}
