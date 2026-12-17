import { useLayoutEffect } from "react";
import { useSplashDemandState } from "../../features/startup-splash/splashDemand";
import { StartupSplashHost } from "../../features/startup-splash/StartupSplashHost";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { applyDocumentTheme } from "../providers/documentTheme";

/**
 * 主窗口唯一的加载画面层，挂在数据升级闸门和主壳外面（见 `splashDemand`）。
 * 刷新后最先等的是升级闸门，那时 ThemeBridge 还没挂上、`<html>` 没有明暗 class，
 * 加载画面的底色和线条色都读 CSS 变量：在这里先按主题 store 挂上，免得深色用户先闪一下浅色。
 */
export function AppSplashLayer() {
  const { active, minHold, statusKey } = useSplashDemandState();
  const isDark = useThemeStore(selectIsDark);
  useLayoutEffect(() => {
    if (active) applyDocumentTheme(isDark);
  }, [active, isDark]);
  return <StartupSplashHost active={active} minHold={minHold} statusKey={statusKey} loginTheme />;
}
