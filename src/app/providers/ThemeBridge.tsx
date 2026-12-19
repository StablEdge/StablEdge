import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ConfigProvider, theme as antdTheme } from "antd";
import { ANTD_LOCALE_MAP, DEFAULT_LOCALE, isAppLocale } from "../../i18n/constants";
import {
  useThemeStore,
  selectIsDark,
  getFontSizePx,
  getFontFamilyValue,
  selectEffectiveBackdropStyle,
} from "../../stores/themeStore";
import {
  BACKDROP_REASON_DISABLED,
  isExpectedBackdropReason,
} from "../../shared/theme/backdropStyle";
import { applyBackdropStyle, applyDocumentTheme } from "./documentTheme";
import {
  CUSTOM_FONT_STACK,
  reloadStoredCustomFont,
  uninstallCustomFontFaces,
} from "../../shared/theme/customFont";
import { useAuthStore } from "../../stores/authStore";
import { useCustomFontStore } from "../../stores/customFontStore";
import { invokeCmd, invokeCommand } from "../../platform/invoke";
import { isMacOS } from "../../platform/os";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { isFocusPickWindow } from "../../platform/focusPickWindow";
import { isPluginWindowShell } from "../../platform/pluginWindows";
import { isScreenshotOverlayWindow } from "../../platform/screenshot";
import { THEME_TOKEN, readThemeColor } from "../../shared/theme/themeTokens";
import { TYPE_SCALE_TIERS, TYPE_SCALE_VAR, getTypeScale } from "../../stores/typeScale";
import { useUserThemeStore } from "../../features/theme/store/userThemeStore";
import { applyTypeOffset } from "../../features/theme/runtime/typeScaleOffset";

/**
 * 主题装配桥：包 antd `ConfigProvider`，并把 `useThemeStore` 的状态
 * 同步到 `<html>` 根元素的 `font-size` / `font-family` / `light|dark` class。
 *
 * P6-1：从 `src/App.tsx` 抽离主题相关装配；不新增状态语义，仅"位置搬家"。
 *
 * P6 评审深修第二轮：
 * - `isDark` 派生下沉到 `useThemeStore`（`selectIsDark` selector）。
 *   ThemeBridge 退化为纯映射：消费派生态、写 `<html>` 根 class，不再自己
 *   `matchMedia` / 注册 OS 主题监听。
 * - 这同时修复了 system 模式下 OS 主题切换时 antd `algorithm` 与根 class
 *   不同步的回归（之前 effect 改 class 但不触发 React 重渲染，
 *   `ConfigProvider` 仍停留在旧 algorithm）。
 */
export function ThemeBridge({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  const appLocale = isAppLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE;
  const fontSize = useThemeStore((s) => s.fontSize);
  const fontFamily = useThemeStore((s) => s.fontFamily);
  const customFontActive = useCustomFontStore((s) => s.active && s.label !== "");
  const customFontLabel = useCustomFontStore((s) => s.label);
  const scopeRevision = useAuthStore((s) => s.scopeRevision);
  const isDark = useThemeStore(selectIsDark);
  const backdropStyle = useThemeStore(selectEffectiveBackdropStyle);
  const mode = useThemeStore((s) => s.mode);
  // 只在 macOS 上让主题设置触发宿主同步窗口外观（§22 M1）；其它平台恒为空串，下面的
  // effect 仍只随 isDark / 档位重跑，Windows 的调用时机与 domode 一致。
  const macAppearanceKey = isMacOS() ? `${mode}:${backdropStyle}` : "";
  // 用户主题（SkinBridge 写入）：字体栈前缀、字号偏移；样式修订号变了就重读主色给 antd。
  const themeFontPrefix = useUserThemeStore((s) => s.runtime.fontPrefix);
  const themeTypeOffset = useUserThemeStore((s) => s.runtime.typeOffset);
  const skinRevision = useUserThemeStore((s) => s.runtime.revision);

  const globalFontSize = getFontSizePx(fontSize);
  const globalFontFamily =
    themeFontPrefix + (customFontActive ? CUSTOM_FONT_STACK : getFontFamilyValue(fontFamily));
  const [primary, setPrimary] = useState("");

  // 字体文件跟着账号走：换账号后重新读这个账号自己的目录，读不到就卸掉旧字形。
  // 未启用时也要装上，设置里的下拉项要用它自己的字形显示。
  useEffect(() => {
    if (!customFontLabel) {
      uninstallCustomFontFaces();
      return;
    }
    let cancelled = false;
    void reloadStoredCustomFont().then((label) => {
      if (cancelled) return;
      const store = useCustomFontStore.getState();
      if (!label) store.forget();
      else if (label !== store.label) useCustomFontStore.setState({ label });
    });
    return () => {
      cancelled = true;
    };
  }, [customFontLabel, scopeRevision]);

  useEffect(() => {
    const root = window.document.documentElement;
    root.style.fontSize = `${globalFontSize}px`;
    root.style.fontFamily = globalFontFamily;
    // 语义字号档按这一档设置取整数像素，tailwind 的 text-micro…text-title 与 index.css 读它们。
    const scale = applyTypeOffset(getTypeScale(globalFontSize), themeTypeOffset);
    for (const tier of TYPE_SCALE_TIERS) {
      root.style.setProperty(TYPE_SCALE_VAR[tier], `${scale[tier]}px`);
    }
  }, [globalFontSize, globalFontFamily, themeTypeOffset]);

  useLayoutEffect(() => {
    // 先挂上 .dark，再读计算色。放到 useEffect 里会读到切换前的那一套。
    applyDocumentTheme(isDark);
    setPrimary(readThemeColor(THEME_TOKEN.PRIMARY));
  }, [isDark, skinRevision]);

  useLayoutEffect(() => {
    applyBackdropStyle(backdropStyle);
  }, [backdropStyle]);

  useEffect(() => {
    const root = window.document.documentElement;
    applyDocumentTheme(isDark);
    // 插件窗口的外观归壳页与宿主建窗决定（app 外壳的背板由宿主建窗时挂上）：这里再挂
    // Acrylic/Mica 会把透明无框窗口圆角外的透明区铺成背板底色（深色主题下就是黑角）。
    if (isPluginWindowShell()) return;
    // 专注选择小窗是带标题栏的不透明普通窗口，宿主也不让它调 `window_set_backdrop`：直接走实色。
    // 截图框选窗铺满冻结画面、同样没有这条命令的权限，一样处理。
    if (isFocusPickWindow() || isScreenshotOverlayWindow()) {
      root.dataset.nativeBackdrop = "none";
      return;
    }
    // 让系统级窗口毛玻璃（Win11 Mica / Win10 Acrylic / macOS Vibrancy）明暗
    // 跟随 App 主题。结果写到根节点：index.css 按 `data-native-backdrop="none"` 把
    // `--system-backdrop-bg` 切成实色——窗口是 transparent:true，没有系统模糊时
    // 半透明层会直接透出桌面，不能当兜底。宿主侧同时把 status 写进 host.log。
    // macOS：先把主题设置与背景档位交给宿主（设 NSWindow.appearance，跟随系统时为 nil；
    // 档位含 mac 专属的 glass），等它落定再套背板——mac 宿主按 window_appearance 里的档位
    // 决定套不套 vibrancy / 液态玻璃。失败不挡背板。其它平台不调。
    const appearanceSynced: Promise<void> = macAppearanceKey
      ? invokeCommand<void>(CMD.WINDOW_MACOS_SET_APPEARANCE, {
          mode: useThemeStore.getState().mode,
          backdropStyle,
        }).catch((error) => logger.warn("[window-appearance] 同步 macOS 窗口外观失败", error))
      : Promise.resolve();
    // 每次都带上生效档位：宿主不落盘，启动时这第一次调用就把持久化的档位交过去，
    // 纯色用户重启不会先闪一下磨砂。
    // plugin-window-bg: gated — 插件窗口已由上面的 isPluginWindowShell() 提前返回。
    const applyBackdrop = () =>
      invokeCmd(CMD.WINDOW_SET_BACKDROP, { dark: isDark, style: backdropStyle });
    void (macAppearanceKey ? appearanceSynced.then(applyBackdrop) : applyBackdrop())
      .then((status) => {
        root.dataset.nativeBackdrop = status.effect;
        if (status.reason) root.dataset.nativeBackdropReason = status.reason;
        else delete root.dataset.nativeBackdropReason;
        useThemeStore
          .getState()
          ._setNativeBackdropDisabled(status.reason === BACKDROP_REASON_DISABLED);
        if (!status.applied && !isExpectedBackdropReason(status.reason)) {
          logger.warn("[window-backdrop] 原生磨砂不可用，已切实色兜底", status);
        }
      })
      .catch((error) => {
        root.dataset.nativeBackdrop = "none";
        root.dataset.nativeBackdropReason = "command_failed";
        logger.warn("[window-backdrop] 设置原生磨砂失败，已切实色兜底", error);
      });
  }, [isDark, backdropStyle, macAppearanceKey]);

  return (
    <ConfigProvider
      locale={ANTD_LOCALE_MAP[appLocale]}
      theme={{
        algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          fontSize: globalFontSize,
          fontFamily: globalFontFamily,
          ...(primary ? { colorPrimary: primary } : {}),
        },
      }}
    >
      {children}
    </ConfigProvider>
  );
}
