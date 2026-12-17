/**
 * 换肤桥：把当前账号生效的用户主题铺到本窗口。
 *
 * - 挂载时 load 一次；收到 `ui_theme_changed`（任何窗口应用 / 撤回 / 重置）再 load。
 * - token 覆盖项写成 `<head>` 末尾一段 `:root` 级样式，明暗两组跟着根元素 `.dark` 走；
 *   尺寸参数里的输入框高度、气泡宽度接在同一段后面，侧栏宽度与对话区档位写进 store。
 * - 资源（字体、图标）转成本主题的 objectURL，换主题时整池撤销。
 * - 字体用 `FontFace` 装（最多 2 个），界面字体栈前缀与字号偏移写进 store，由 ThemeBridge 叠加。
 * - 发给插件面板的 `--se-*` 变量算好放进 store，由插件面板经 `host.theme_changed` 下发。
 *
 * 按账号挂载（AppShell 以账号作用域为 key）：换账号时卸载，卸载即还原官方外观。
 * 区块背景、品牌标志、窗口图标、首帧缓存与启动崩溃保护在 `runtime/themeExtras.ts`（P7），这里只挂接。
 */
import { useEffect, useLayoutEffect } from "react";
import type { ThemePayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { isPluginWindowShell } from "../../platform/pluginWindows";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { loadActiveTheme } from "./actions/themeActions";
import { themeApi } from "./api/themeApi";
import { applyThemeIcons, clearAppliedThemeIcons } from "./runtime/applyThemeIcons";
import { createThemeAssetPool, type ThemeAssetPool } from "./runtime/themeAssetUrls";
import {
  applyFirstFrameCache,
  applyThemeExtras,
  clearThemeExtras,
  prepareThemeStartup,
} from "./runtime/themeExtras";
import {
  installThemeFonts,
  themeFontStackPrefix,
  uninstallThemeFonts,
  type ThemeFontSource,
} from "./runtime/themeFonts";
import { readPluginThemeVars, samePluginVars } from "./runtime/pluginThemeVars";
import { buildThemeLayoutCss, normalizeThemeLayoutMetrics } from "./runtime/themeLayoutVars";
import {
  buildThemeTokenCss,
  readThemeStyleElement,
  writeThemeStyle,
} from "./runtime/themeTokenCss";
import { normalizeTypeOffset } from "./runtime/typeScaleOffset";
import { useUserThemeStore } from "./store/userThemeStore";

let currentPool: ThemeAssetPool | null = null;

function swapPool(payload: ThemePayload | null): ThemeAssetPool | null {
  currentPool?.revokeAll();
  currentPool = payload
    ? createThemeAssetPool(payload.assets, (hash, offset, length) =>
        themeApi.readAsset(payload.themeId, hash, offset, length),
      )
    : null;
  return currentPool;
}

async function loadFontSources(
  payload: ThemePayload,
  pool: ThemeAssetPool,
): Promise<ThemeFontSource[]> {
  const font = payload.manifest.typography?.font;
  const slots = [
    ["latin", font?.latin],
    ["other", font?.other],
  ] as const;
  const out: ThemeFontSource[] = [];
  for (const [slot, hash] of slots) {
    if (!hash) continue;
    const data = await pool.buffer(hash);
    if (data) out.push({ slot, data });
  }
  return out;
}

/** 铺一份主题（null = 官方默认）。池子途中被换掉就放弃后续步骤。 */
async function applyPayload(payload: ThemePayload | null, loaded: boolean): Promise<void> {
  const pool = swapPool(payload);
  const manifest = payload?.manifest ?? null;
  writeThemeStyle(buildThemeTokenCss(manifest?.tokens) + buildThemeLayoutCss(manifest?.layout));
  const store = useUserThemeStore.getState();
  const typeOffset = normalizeTypeOffset(manifest?.typography?.offset);
  const hasRegions = Object.keys(manifest?.regions ?? {}).length > 0;
  // 先把样式和字号铺上，字体与图标异步读完再补，界面不必等资源。
  store.setRuntime({
    typeOffset,
    overrides: { backdrop: hasRegions, font: !!manifest?.typography?.font },
    layout: normalizeThemeLayoutMetrics(manifest?.layout),
  });
  const extras = applyThemeExtras(payload, pool, loaded);
  if (!payload || !pool) {
    uninstallThemeFonts();
    clearAppliedThemeIcons();
    useUserThemeStore.getState().setRuntime({ fontPrefix: "" });
    return;
  }
  const [fonts] = await Promise.all([
    loadFontSources(payload, pool),
    applyThemeIcons(manifest, pool),
    extras,
  ]);
  if (pool.revoked) return;
  const slots = await installThemeFonts(fonts);
  if (pool.revoked) return;
  useUserThemeStore.getState().setRuntime({ fontPrefix: themeFontStackPrefix(slots) });
}

function teardown(): void {
  currentPool?.revokeAll();
  currentPool = null;
  writeThemeStyle("");
  uninstallThemeFonts();
  clearAppliedThemeIcons();
  clearThemeExtras();
  useUserThemeStore.getState().clear();
}

export function SkinBridge(): null {
  const payload = useUserThemeStore((s) => s.payload);
  const runtimeRevision = useUserThemeStore((s) => s.runtime.revision);
  const isDark = useThemeStore(selectIsDark);

  useEffect(() => {
    // plugin-window-bg: gated — 插件窗口壳页不挂换肤，外观归插件自绘与宿主建窗。
    if (isPluginWindowShell()) return undefined;
    void prepareThemeStartup().then(loadActiveTheme);
    const off = listenHostEvent(EVENT.HOST.UI_THEME_CHANGED, () => {
      void loadActiveTheme();
    });
    return () => {
      void off.then((unlisten) => unlisten());
      teardown();
    };
  }, []);

  const loaded = useUserThemeStore((s) => s.loaded);
  const themeKey = payload ? `${payload.themeId}:${payload.revision}` : loaded ? "official" : "";
  useLayoutEffect(() => {
    if (isPluginWindowShell()) return;
    const state = useUserThemeStore.getState();
    // 首帧：真值还没 load 回来时先套上次缓存的变量，不铺「空主题」。
    if (!state.loaded && applyFirstFrameCache()) return;
    void applyPayload(state.payload, state.loaded).catch((error) =>
      logger.warn("apply user theme failed", error),
    );
  }, [themeKey]);

  // 插件变量要读计算值：等 ThemeBridge 把字体栈与字号写到根元素之后（下一帧）再读。
  useEffect(() => {
    if (isPluginWindowShell() || typeof requestAnimationFrame === "undefined") return undefined;
    const frame = requestAnimationFrame(() => {
      const { runtime } = useUserThemeStore.getState();
      const vars = readPluginThemeVars({
        styleElement: readThemeStyleElement(),
        fontPrefix: runtime.fontPrefix,
        typeOffsetApplied: !!runtime.typeOffset,
      });
      if (samePluginVars(vars, runtime.pluginVars)) return;
      useUserThemeStore.setState((state) => ({
        runtime: { ...state.runtime, pluginVars: vars },
      }));
    });
    return () => cancelAnimationFrame(frame);
  }, [runtimeRevision, isDark]);

  return null;
}
