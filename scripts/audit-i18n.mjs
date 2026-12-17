// 多语言键位审计：以 zh-CN 为基准，列出各语言各命名空间缺失/多余的键。
// 用法：node scripts/audit-i18n.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const LOCALES_DIR = join(import.meta.dirname, "..", "src", "i18n", "locales");
const BASE = "zh-CN";

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

const locales = readdirSync(LOCALES_DIR).filter((d) =>
  statSync(join(LOCALES_DIR, d)).isDirectory(),
);
const namespaces = readdirSync(join(LOCALES_DIR, BASE)).filter((f) => f.endsWith(".json"));

let totalMissing = 0;
let totalExtra = 0;
const report = {};

for (const locale of locales) {
  if (locale === BASE) continue;
  for (const ns of namespaces) {
    const baseKeys = Object.keys(
      flatten(JSON.parse(readFileSync(join(LOCALES_DIR, BASE, ns), "utf8"))),
    );
    let target;
    try {
      target = flatten(JSON.parse(readFileSync(join(LOCALES_DIR, locale, ns), "utf8")));
    } catch {
      report[locale] ??= {};
      report[locale][ns] = { missingFile: true };
      totalMissing += baseKeys.length;
      continue;
    }
    const targetKeys = new Set(Object.keys(target));
    const baseSet = new Set(baseKeys);
    const missing = baseKeys.filter((k) => !targetKeys.has(k));
    const extra = [...targetKeys].filter((k) => !baseSet.has(k));
    if (missing.length || extra.length) {
      report[locale] ??= {};
      report[locale][ns] = { missing, extra };
      totalMissing += missing.length;
      totalExtra += extra.length;
    }
  }
}

if (Object.keys(report).length === 0) {
  console.log("OK: all locales are in sync with zh-CN.");
} else {
  for (const [locale, nss] of Object.entries(report)) {
    console.log(`\n=== ${locale} ===`);
    for (const [ns, info] of Object.entries(nss)) {
      if (info.missingFile) {
        console.log(`  [${ns}] FILE MISSING`);
        continue;
      }
      if (info.missing.length)
        console.log(`  [${ns}] missing ${info.missing.length}: ${info.missing.join(", ")}`);
      if (info.extra.length)
        console.log(`  [${ns}] extra ${info.extra.length}: ${info.extra.join(", ")}`);
    }
  }
  console.log(`\nTotal missing: ${totalMissing}, total extra: ${totalExtra}`);
  process.exitCode = 1;
}
