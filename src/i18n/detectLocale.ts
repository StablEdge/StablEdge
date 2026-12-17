import { getSystemLocale } from "../api/appInfo";
import {
  DEFAULT_LOCALE,
  isAppLocale,
  isUiLocalePref,
  LOCALE_PREF_SYSTEM,
  type AppLocale,
  type UiLocalePref,
} from "./constants";

/**
 * 把一个 BCP-47 风格标签（如 `"zh-CN"` / `"en-US"` / 系统 `navigator.language`）
 * 映射到已支持的 `AppLocale`；无法识别时返回 `null`（由调用方决定回落策略）。
 *
 * `detectLocale`（navigator 兜底）与 `resolveSystemLocale`（OS 原生查询兜底）
 * 共用同一套前缀匹配规则，避免"两条系统语言检测路径判定结果不一致"。
 */
function mapLocaleTag(tag: string): AppLocale | null {
  const nav = tag.toLowerCase();
  if (!nav) return null;
  if (nav.startsWith("ms")) return "ms-MY";
  if (nav.startsWith("th")) return "th-TH";
  if (nav.startsWith("bn")) return "bn-BD";
  if (nav.startsWith("ko")) return "ko-KR";
  if (nav.startsWith("ja")) return "ja-JP";
  if (nav.startsWith("ar")) return "ar-EG";
  if (nav.startsWith("ru")) return "ru-RU";
  if (nav.startsWith("de")) return "de-DE";
  if (nav.startsWith("pt")) return "pt-BR";
  if (nav.startsWith("fr")) return "fr-FR";
  if (nav.startsWith("es")) return "es-ES";
  if (nav.startsWith("en")) return "en-US";
  if (nav.startsWith("zh-hk") || nav.startsWith("zh-mo")) return "zh-HK";
  if (nav.startsWith("zh-tw") || nav.startsWith("zh-hant")) {
    return "zh-TW";
  }
  if (nav.startsWith("zh")) return "zh-CN";
  return null;
}

/**
 * 解析界面语言 pref → 实际 AppLocale（同步、navigator 兜底版）。
 * `system` / 缺失 / 非法 pref 均走 `navigator.language` 映射 → `DEFAULT_LOCALE`。
 *
 * **已知局限**：`navigator.language` 是 WebView 运行时的语言协商结果，可能与
 * OS「语言和区域」面板的实际设置不一致（尤其是某些机器上 WebView2 固定回落
 * 到安装语言）。真正的"跟随系统"应使用 [`resolveSystemLocale`]（OS 原生查询 +
 * 本函数兜底）；本函数保留作为**同步兜底**（首次渲染 / 非 Tauri 环境 / 单测）。
 */
export function detectLocale(storedPref?: string): AppLocale {
  if (storedPref && isAppLocale(storedPref)) {
    return storedPref;
  }

  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return mapLocaleTag(nav) ?? DEFAULT_LOCALE;
}

/**
 * "界面语言 = 跟随系统"的**真实**系统查询：向宿主要 OS 当前显示语言
 * （`app_get_system_locale`，Windows 走 `GetUserDefaultLocaleName`），映射不到
 * 已支持语言、命令失败（非 Tauri 环境 / 冷启动异常）时静默回落
 * [`detectLocale`]（`navigator.language` 映射）。
 *
 * 调用方：`src/i18n/I18nAppShell.tsx`——仅当 `ui.locale` pref 为 `system` /
 * 未显式设置时才需要调用；已选定具体语言时直接用该值，不产生额外 IPC。
 */
export async function resolveSystemLocale(): Promise<AppLocale> {
  try {
    const raw = await getSystemLocale();
    const mapped = mapLocaleTag(raw);
    if (mapped) return mapped;
  } catch {
    // best-effort：非 Tauri 环境（单测 / web 预览）或宿主查询异常，回落 navigator。
  }
  return detectLocale();
}

/** 读取 ui.locale pref 原始值；缺省视为跟随系统。 */
export function readUiLocalePref(storedPref?: string): UiLocalePref {
  if (storedPref && isUiLocalePref(storedPref)) return storedPref;
  return LOCALE_PREF_SYSTEM;
}
