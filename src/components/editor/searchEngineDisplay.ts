import type { TFunction } from "i18next";
import baiduIconRaw from "../../assets/system/baidu.svg?raw";
import bingIconRaw from "../../assets/system/bing.svg?raw";
import googleIconRaw from "../../assets/system/google.svg?raw";
import type { SearchEngineDef, SearchEngineId } from "./constants";

/**
 * 地址栏搜索引擎的展示名。Google、Bing 各语言同形，直接用 `SearchEngineDef.label`；
 * 百度在中文界面叫「百度」、其他语言叫 Baidu，走语言包（U-17）。
 */
const LOCALIZED_ENGINE_KEYS: Partial<Record<SearchEngineId, string>> = {
  baidu: "browser.searchEngine.baidu",
};

const ENGINE_LABEL_NAMESPACE = "editor";

export function searchEngineLabel(engine: SearchEngineDef, t: TFunction): string {
  const key = LOCALIZED_ENGINE_KEYS[engine.id];
  return key ? t(key, { ns: ENGINE_LABEL_NAMESPACE, defaultValue: engine.label }) : engine.label;
}

const SEARCH_ENGINE_ICON_RAW: Record<SearchEngineId, string> = {
  baidu: baiduIconRaw,
  google: googleIconRaw,
  bing: bingIconRaw,
};

/** 搜索引擎图标的 SVG 文本：填色跟随文字色，统一 20px。 */
export function searchEngineIconSvg(id: SearchEngineId): string {
  return SEARCH_ENGINE_ICON_RAW[id]
    .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"')
    .replace(/width="\d+"/, 'width="20"')
    .replace(/height="\d+"/, 'height="20"');
}
