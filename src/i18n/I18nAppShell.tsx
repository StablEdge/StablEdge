import { useEffect, useState, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { useUiPreferences } from "../stores/uiPreferencesStore";
import { ThemeBridge } from "../app/providers/ThemeBridge";
import { GlobalEditContextMenu } from "../shared/ui/editMenu";
import { OpenWithHost } from "../features/open-with/OpenWithHost";
import { isFocusPickWindow } from "../platform/focusPickWindow";
import { isPluginWindowShell } from "../platform/pluginWindows";
import { isScreenshotOverlayWindow } from "../platform/screenshot";
import { isAppLocale, PREF_KEY_UI_LOCALE, type AppLocale } from "./constants";
import { detectLocale, resolveSystemLocale } from "./detectLocale";
import { i18n, initI18n } from "./index";

/**
 * 解析当前应该使用的界面语言。
 *
 * - 偏好尚未加载完成：用同步 `detectLocale()`（navigator 兜底）先出一版，
 *   避免首屏阻塞在一次 IPC 往返上——偏好有结果后会重新解析一次（读取失败按缺失处理）。
 * - 偏好显式选定了某个受支持语言：直接用它，不发起任何系统查询。
 * - 偏好为 `system` / 缺失：调用 [`resolveSystemLocale`] 做**真实**的 OS
 *   系统语言查询（而非信任 `navigator.language`）。
 */
async function resolveAppLocale(
  prefsLoaded: boolean,
  prefLocale: string | undefined,
): Promise<AppLocale> {
  if (!prefsLoaded) return detectLocale(undefined);
  if (prefLocale && isAppLocale(prefLocale)) return prefLocale;
  return resolveSystemLocale();
}

/**
 * 应用级 i18n 装配：等 UI 偏好就绪后 initI18n，再包 react-i18next Provider
 * 与 ThemeBridge（antd locale 同步）。通用右键编辑菜单也挂在这里：登录页 / 引导页 /
 * 主界面都在 Provider 里，且菜单文案需要 i18n 已就绪。打开方式的全局弹框同理。
 */
export function I18nAppShell({ children }: { children: ReactNode }) {
  // 读取失败也算有结果：按偏好缺失走系统语言，且不再重复触发 load（store 已重试过）。
  const prefsLoaded = useUiPreferences((s) => s.loaded || s.loadFailed);
  const prefLocale = useUiPreferences((s) => s.values[PREF_KEY_UI_LOCALE]);
  const loadPrefs = useUiPreferences((s) => s.load);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!prefsLoaded) void loadPrefs();
  }, [prefsLoaded, loadPrefs]);

  useEffect(() => {
    let cancelled = false;

    void resolveAppLocale(prefsLoaded, prefLocale).then((locale) => {
      if (cancelled) return;
      void initI18n(locale).then(() => {
        if (!cancelled) setReady(true);
      });
    });

    return () => {
      cancelled = true;
    };
  }, [prefsLoaded, prefLocale]);

  // 语言包就绪前只铺窗口底色，不转圈：紧接着主壳的启动加载画面就出来（它的读屏句要走 i18n），
  // 先转一下圈再换成加载画面反而多闪一次。
  if (!ready) {
    return <div className="min-h-screen bg-app" />;
  }

  return (
    <I18nextProvider i18n={i18n}>
      <ThemeBridge>
        {children}
        <GlobalEditContextMenu />
        {/* 插件窗口的 IPC 被宿主白名单收窄，且没有编辑器 / 文件树 / 打开方式入口；
            这些弹框会调用 plugin_list 等白名单外命令，在那里只会被拒绝。专注选择小窗、截图框选窗同理。 */}
        {!isPluginWindowShell() && !isFocusPickWindow() && !isScreenshotOverlayWindow() && (
          <OpenWithHost />
        )}
      </ThemeBridge>
    </I18nextProvider>
  );
}
