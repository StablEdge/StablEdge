/**
 * 对话布局分段控件（对话区宽度 / 对话字体）的选项文案逐语言实测过宽度，刚好放得下一行。
 * 上限取 domode 71b953e36 中已实测能放下的文案：10 个翻译语种来自当时 i18n-glossary.json 的 pinned，
 * en-US 与 zh-CN 来自当时本测试（原 i18n-chat-layout-pins.test.mjs）的直接断言。
 * 各语种现值按字素簇（Intl.Segmenter）计长度，不得长于同语种同 key 的实测文案。
 * 只读 locale 文件，不联网、不写文件。要加长这些文案，先实测控件宽度，再改这里的常量。
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";

const LOCALES_DIR = join(dirname(fileURLToPath(import.meta.url)), "../src/i18n/locales");
const NS = "settings";
const KEYS = [
  "general.chatColumnWidth.auto",
  "general.chatColumnWidth.standard",
  "general.chatColumnWidth.wide",
  "general.chatColumnWidth.widest",
  "general.chatColumnWidth.fill",
  "general.chatFontFamily.default",
  "general.chatFontFamily.sans",
  "general.chatFontFamily.serif",
  "general.chatFontFamily.mono",
];

/** domode 71b953e36 本测试对 en-US 的直接断言（实测放得下）。 */
const EN_US_MEASURED_71B953E36 = {
  "general.chatColumnWidth.auto": "Auto",
  "general.chatColumnWidth.standard": "Standard",
  "general.chatColumnWidth.wide": "Wide",
  "general.chatColumnWidth.widest": "Widest",
  "general.chatColumnWidth.fill": "Full",
  "general.chatFontFamily.default": "Default",
  "general.chatFontFamily.sans": "Sans",
  "general.chatFontFamily.serif": "Serif",
  "general.chatFontFamily.mono": "Mono",
};

/** domode 71b953e36 本测试对 zh-CN 的直接断言（实测放得下）。 */
const ZH_CN_MEASURED_71B953E36 = {
  "general.chatColumnWidth.auto": "自动",
  "general.chatColumnWidth.standard": "标准",
  "general.chatColumnWidth.wide": "宽",
  "general.chatColumnWidth.widest": "最宽",
  "general.chatColumnWidth.fill": "铺满",
  "general.chatFontFamily.default": "默认",
  "general.chatFontFamily.sans": "无衬线",
  "general.chatFontFamily.serif": "衬线",
  "general.chatFontFamily.mono": "等宽",
};

/**
 * domode 71b953e36 中 scripts/i18n-glossary.json 的 pinned（逐语言实测放得下的缩短译文），
 * 每行顺序同 KEYS。
 */
const PINNED_MEASURED_71B953E36 = {
  "es-ES": [
    "Auto",
    "Estándar",
    "Ancho",
    "Máx.",
    "Completo",
    "Predet.",
    "Sans serif",
    "Serifa",
    "Mono",
  ],
  "fr-FR": ["Auto", "Standard", "Large", "Max.", "Plein", "Défaut", "Sans", "Serif", "Mono"],
  "pt-BR": ["Auto", "Padrão", "Largo", "Máx.", "Completo", "Padrão", "Sans", "Serifada", "Mono"],
  "de-DE": ["Auto", "Standard", "Breit", "Max.", "Voll", "Standard", "Sans", "Serif", "Mono"],
  "ru-RU": [
    "Авто",
    "Стандарт",
    "Широкий",
    "Макс.",
    "Полный",
    "Базовый",
    "Гротеск",
    "Антиква",
    "Моно",
  ],
  "ar-EG": ["تلقائي", "قياسي", "واسع", "أوسع", "كامل", "الافتراضي", "بدون حواف", "بحواف", "أحادي"],
  "ko-KR": [
    "자동",
    "표준",
    "넓게",
    "가장 넓게",
    "꽉 차게",
    "기본값",
    "산세리프",
    "세리프체",
    "고정 폭",
  ],
  "bn-BD": [
    "অটো",
    "স্ট্যান্ডার্ড",
    "প্রশস্ত",
    "সর্বোচ্চ",
    "পূর্ণ",
    "ডিফল্ট",
    "সান্স",
    "সেরিফ",
    "মনোস্পেস",
  ],
  "ms-MY": ["Auto", "Piawai", "Lebar", "Terluas", "Penuh", "Lalai", "Sans", "Bersirif", "Mono"],
  "th-TH": [
    "อัตโนมัติ",
    "มาตรฐาน",
    "กว้าง",
    "กว้างที่สุด",
    "เต็ม",
    "เริ่มต้น",
    "ไม่มีเชิง",
    "เซริฟ",
    "โมโนสเปซ",
  ],
};

/**
 * domode 71b953e36 中 ja-JP/settings.json 的已上线文案（ja-JP 不在 pinned 里，以当时上线的值为上限），
 * 顺序同 KEYS。
 */
const JA_JP_SHIPPED_71B953E36 = [
  "自動",
  "標準",
  "広め",
  "最大",
  "全体に広げる",
  "既定",
  "サンセリフ",
  "セリフ",
  "等幅",
];

const byKeys = (values) => Object.fromEntries(KEYS.map((k, i) => [k, values[i]]));

/** 每个语种每个 key 的实测文案；zh-TW / zh-HK 与 zh-CN 字宽相同，沿用 zh-CN 的实测值。 */
const FIT_LIMITS = {
  "zh-CN": ZH_CN_MEASURED_71B953E36,
  "zh-TW": ZH_CN_MEASURED_71B953E36,
  "zh-HK": ZH_CN_MEASURED_71B953E36,
  "en-US": EN_US_MEASURED_71B953E36,
  "ja-JP": byKeys(JA_JP_SHIPPED_71B953E36),
  ...Object.fromEntries(
    Object.entries(PINNED_MEASURED_71B953E36).map(([locale, values]) => [locale, byKeys(values)]),
  ),
};

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const graphemeLength = (text) => [...segmenter.segment(text)].length;

function readSettings(locale) {
  const raw = readFileSync(join(LOCALES_DIR, locale, `${NS}.json`), "utf8");
  return JSON.parse(raw.replace(/^\uFEFF/, ""));
}

describe("对话布局选项文案一行放得下", () => {
  it("每个已注册语种都有实测上限，且覆盖全部 KEYS", () => {
    expect(Object.keys(FIT_LIMITS).sort()).toEqual([...I18N_ALL_LOCALES].sort());
    for (const [locale, limits] of Object.entries(FIT_LIMITS)) {
      for (const key of KEYS) expect(typeof limits[key], `${locale} ${key}`).toBe("string");
    }
  });

  it("各语种文案不长于同 key 的实测文案", () => {
    const over = [];
    for (const locale of I18N_ALL_LOCALES) {
      const target = readSettings(locale);
      for (const key of KEYS) {
        const value = target[key];
        const limit = FIT_LIMITS[locale][key];
        if (typeof value !== "string") {
          over.push(`${locale} ${key}: missing`);
        } else if (graphemeLength(value) > graphemeLength(limit)) {
          over.push(
            `${locale} ${key}: ${JSON.stringify(value)} (${graphemeLength(value)}) > ${JSON.stringify(limit)} (${graphemeLength(limit)})`,
          );
        }
      }
    }
    expect(over).toEqual([]);
  });

  it("en-US 与 zh-CN 的缩短文案", () => {
    const pick = (locale) => Object.fromEntries(KEYS.map((k) => [k, readSettings(locale)[k]]));
    expect(pick("en-US")).toEqual({
      "general.chatColumnWidth.auto": "Auto",
      "general.chatColumnWidth.standard": "Standard",
      "general.chatColumnWidth.wide": "Wide",
      "general.chatColumnWidth.widest": "Widest",
      "general.chatColumnWidth.fill": "Full",
      "general.chatFontFamily.default": "Default",
      "general.chatFontFamily.sans": "Sans",
      "general.chatFontFamily.serif": "Serif",
      "general.chatFontFamily.mono": "Mono",
    });
    expect(pick("zh-CN")).toEqual({
      "general.chatColumnWidth.auto": "自动",
      "general.chatColumnWidth.standard": "标准",
      "general.chatColumnWidth.wide": "宽",
      "general.chatColumnWidth.widest": "最宽",
      "general.chatColumnWidth.fill": "铺满",
      "general.chatFontFamily.default": "默认",
      "general.chatFontFamily.sans": "无衬线",
      "general.chatFontFamily.serif": "衬线",
      "general.chatFontFamily.mono": "等宽",
    });
  });
});
