import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_FONT_FAMILY_MODES } from "../../../shared/theme/chatLayout";
import { previewFontFamily } from "./chatLayoutOptions";
import { chatFontFamilyStack } from "./useChatTypography";

const STACK = '"JetBrains Mono", monospace';
const LOCALES_DIR = join(__dirname, "../../../i18n/locales");
/** 字体选项名字能用预览字体渲染的语言；其余文字系统一律跟随界面字体。 */
const PREVIEW_LOCALES = [
  "zh-CN",
  "zh-TW",
  "zh-HK",
  "en-US",
  "de-DE",
  "es-ES",
  "fr-FR",
  "pt-BR",
  "ms-MY",
  "ko-KR",
  "ja-JP",
];
const UI_FONT_LOCALES = ["ar-EG", "th-TH", "bn-BD", "ru-RU"];

function labelsOf(locale: string): Record<string, string> {
  const raw = readFileSync(join(LOCALES_DIR, locale, "settings.json"), "utf8");
  const settings = JSON.parse(raw.replace(/^\uFEFF/, "")) as Record<string, string>;
  return Object.fromEntries(
    CHAT_FONT_FAMILY_MODES.map((mode) => [mode, settings[`general.chatFontFamily.${mode}`]]),
  );
}

describe("previewFontFamily：字体选项名字只在拉丁 / CJK 文字上用预览字体", () => {
  it("拉丁、汉字、假名、谚文（含数字、标点、空格）用预览字体", () => {
    const labels = ["Mono", "Sans-serif", "Máx.", "等宽", "默認", "モノ", "산세리프", "Predet."];
    for (const label of labels) {
      expect(previewFontFamily(label, STACK)).toBe(STACK);
    }
  });

  it("阿拉伯、泰、孟加拉、西里尔文字回退界面字体；混排也回退", () => {
    for (const label of ["أحادي", "بحواف", "โมโน", "মনোস্পেস", "Моно", "Mono أحادي"]) {
      expect(previewFontFamily(label, STACK)).toBeUndefined();
    }
  });

  it("没有字体栈（「默认」跟随界面字体）时不给", () => {
    expect(previewFontFamily("Default", null)).toBeUndefined();
  });

  it("15 种语言的实际文案按上面的规则分流", () => {
    for (const locale of [...PREVIEW_LOCALES, ...UI_FONT_LOCALES]) {
      const labels = labelsOf(locale);
      for (const mode of CHAT_FONT_FAMILY_MODES) {
        const stack = chatFontFamilyStack(mode);
        const expected = stack && PREVIEW_LOCALES.includes(locale) ? stack : undefined;
        expect(previewFontFamily(labels[mode], stack), `${locale} ${mode}`).toBe(expected);
      }
    }
  });
});
