import { AppShell } from "./app/shell/AppShell";
import { AppSplashLayer } from "./app/shell/AppSplashLayer";
import {
  ColleagueImWindowBoundary,
  FocusPickWindowBoundary,
  PluginWindowBoundary,
  ScreenshotOverlayBoundary,
} from "./app/shell/StandaloneWindowBoundaries";
import { StorageUpgradeGate } from "./features/diagnostics";
import { FocusPickWindowShell } from "./features/focus/pickWindow/FocusPickWindowShell";
import { PluginWindowShell } from "./features/plugin-window";
import { ScreenshotOverlayShell } from "./features/screenshot-overlay/ScreenshotOverlayShell";
import { TEAM_SHARE_VIEWS } from "./flavor/teamShareViews";
import { I18nAppShell } from "./i18n/I18nAppShell";
import { isFocusPickWindow } from "./platform/focusPickWindow";
import { isPluginWindowShell } from "./platform/pluginWindows";
import { isScreenshotOverlayWindow } from "./platform/screenshot";

/**
 * 应用根：仅做装配——应用主壳（内含 i18n 与主题桥）。
 *
 * P6-1：将启动期副作用、sidecar lifecycle、auth、config、渲染分支链
 * 抽到 `src/app/shell/AppShell.tsx`；将 antd `ConfigProvider` 与
 * 主题/字体 root 同步抽到 `src/app/providers/ThemeBridge.tsx`；
 * 窗口分流常量集中到 `src/app/windows.ts`。
 *
 * `StorageUpgradeGate` 在最外层：启动期数据升级期间 AppState 尚未注册，
 * 升级结束前不挂载 `AppShell`。
 *
 * 插件窗口（label `plugin-window-*`）只在应用已启动后由宿主创建，且其 IPC 被宿主
 * 白名单收窄：不走升级闸门和 AppShell 的启动流程（sidecar / auth / config），只挂
 * i18n + 主题与壳页。悬浮 IM 窗（单例 label `colleague-im`）同理，自己接管宿主会话。
 * 终端版专注的选择小窗（label `focus-picker-*`）也一样：只挂 i18n + 主题与选择器。
 * 截图框选窗（label `screenshot-overlay-*`）同理：只挂 i18n + 主题与框选标注。
 * 这四个窗口各套一道整窗错误边界（见 `StandaloneWindowBoundaries`），不再落到根边界的深色错误页。
 */
export default function App() {
  if (TEAM_SHARE_VIEWS.isColleagueImWindow()) {
    return (
      <I18nAppShell>
        <ColleagueImWindowBoundary>
          <TEAM_SHARE_VIEWS.ColleagueImWindowShell />
        </ColleagueImWindowBoundary>
      </I18nAppShell>
    );
  }
  if (isFocusPickWindow()) {
    return (
      <I18nAppShell>
        <FocusPickWindowBoundary>
          <FocusPickWindowShell />
        </FocusPickWindowBoundary>
      </I18nAppShell>
    );
  }
  if (isScreenshotOverlayWindow()) {
    return (
      <I18nAppShell>
        <ScreenshotOverlayBoundary>
          <ScreenshotOverlayShell />
        </ScreenshotOverlayBoundary>
      </I18nAppShell>
    );
  }
  if (isPluginWindowShell()) {
    return (
      <I18nAppShell>
        <PluginWindowBoundary>
          <PluginWindowShell />
        </PluginWindowBoundary>
      </I18nAppShell>
    );
  }
  // 加载画面层在闸门外面：刷新后先等升级闸门、再等主壳，全程是同一个加载画面。
  return (
    <>
      <StorageUpgradeGate>
        <AppShell />
      </StorageUpgradeGate>
      <AppSplashLayer />
    </>
  );
}
