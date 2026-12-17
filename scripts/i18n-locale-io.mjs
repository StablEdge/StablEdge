/**
 * locale JSON 的只读加载与全库占位符比对（check-i18n-placeholders / forbidden / cjk 共用）。
 * 现有 locale 文件都是扁平的 `key: string`；本模块不写任何文件，语言包全部手写。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { placeholderDiff } from "./i18n-shared.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LOCALES_DIR = join(ROOT, "src/i18n/locales");
export const SOURCE_LOCALE = "en-US";

// 容忍 BOM：历史上有 locale 文件带 UTF-8 BOM，`JSON.parse` 会当成非法首字符。
export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}

/** 一个 locale 目录下全部 namespace：{ ns: { key: value } }；目录不存在时为 null。 */
export function loadLocale(locale, localesDir = LOCALES_DIR) {
  const dir = join(localesDir, locale);
  if (!existsSync(dir)) return null;
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => [f.replace(/\.json$/, ""), readJson(join(dir, f))]),
  );
}

/**
 * 一个 locale 相对 en-US 的占位符差异：只比较双方都是字符串的 key
 * （缺 key / 多 key 由 check-i18n-keys 负责）。
 * @returns {{ locale: string, id: string, missing: string[], extra: string[] }[]}
 */
export function placeholderMismatches(locale, enFiles, localeFiles) {
  const out = [];
  for (const [ns, source] of Object.entries(enFiles)) {
    const target = localeFiles?.[ns];
    if (!target) continue;
    for (const [key, en] of Object.entries(source)) {
      const value = target[key];
      if (typeof en !== "string" || typeof value !== "string") continue;
      const { missing, extra } = placeholderDiff(en, value);
      if (missing.length > 0 || extra.length > 0) {
        out.push({ locale, id: `${ns}:${key}`, missing, extra });
      }
    }
  }
  return out;
}
