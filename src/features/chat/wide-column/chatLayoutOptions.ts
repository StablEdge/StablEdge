import { useTranslation } from "react-i18next";
import {
  CHAT_COLUMN_WIDTH_MODES,
  CHAT_FONT_FAMILY_MODES,
  type ChatColumnWidthMode,
  type ChatFontFamilyMode,
} from "../../../shared/theme/chatLayout";
import { DEFAULT_FONT_SIZE, FONT_SIZE_OPTIONS, type FontSizeKey } from "../../../stores/themeStore";
import { chatFontFamilyStack } from "./useChatTypography";

export interface ChatLayoutOption<T extends string> {
  value: T;
  label: string;
  /**
   * 名字用这个字体栈渲染，字体选项靠它显示各自的字形。只在名字是拉丁 / CJK 文字时给（见
   * `previewFontFamily`），其它文字系统不给，跟随界面字体。
   */
  fontFamily?: string;
}

/**
 * 只由拉丁字母、汉字、假名、谚文和通用符号（数字、标点、空格）组成。字体栈里的字体
 * （Inter / JetBrains Mono / Source Han Serif 等）只覆盖这些文字；阿拉伯文放进等宽字体会拆成不连写的
 * 独立字母，泰文、孟加拉文、西里尔文落到回退字体里，字形既不代表该字体也可能变形。
 */
const PREVIEWABLE_LABEL_RE =
  /^[\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}]+$/u;

/**
 * 字体选项名字的预览字体：名字是拉丁 / CJK 文字时用它代表的字体栈，其它文字系统
 * （阿拉伯、泰、孟加拉、西里尔等）返回 undefined，跟随界面字体。
 */
export function previewFontFamily(label: string, stack: string | null): string | undefined {
  if (!stack) return undefined;
  return PREVIEWABLE_LABEL_RE.test(label) ? stack : undefined;
}

export interface ChatLayoutOptions {
  width: ChatLayoutOption<ChatColumnWidthMode>[];
  fontFamily: ChatLayoutOption<ChatFontFamilyMode>[];
}

/**
 * 对话区宽度、对话字体的选项与文案。设置 › 通用 和顶部栏布局下拉的「对话布局」分区共用
 * 这一份，两边的选项、文案和取值必然一致。
 */
export function useChatLayoutOptions(): ChatLayoutOptions {
  const { t } = useTranslation("settings");
  return {
    width: CHAT_COLUMN_WIDTH_MODES.map((mode) => ({
      value: mode,
      label: t(`general.chatColumnWidth.${mode}`),
    })),
    fontFamily: CHAT_FONT_FAMILY_MODES.map((mode) => {
      const label = t(`general.chatFontFamily.${mode}`);
      return {
        value: mode,
        label,
        fontFamily: previewFontFamily(label, chatFontFamilyStack(mode)),
      };
    }),
  };
}

/** 全局字号的各档（从小到大），字号拖动条每档一个节点。 */
export const FONT_SIZE_STEPS: readonly FontSizeKey[] = FONT_SIZE_OPTIONS.map(
  (option) => option.key,
);

/** 字号档按从小到大数的序号，从 1 开始。 */
export function fontSizeStepNumber(key: FontSizeKey): number {
  return FONT_SIZE_STEPS.indexOf(key) + 1;
}

export interface FontSizeLabels {
  /** 某一档的显示名：「第 6 档」，默认档「第 4 档 · 默认」。不写 px（Q299）。 */
  (key: FontSizeKey): string;
  /** 默认档刻度下方的小字「默认」。 */
  defaultMark: string;
  /** 轨道两端小号 / 大号「A」的无障碍名称。 */
  ends: { startLabel: string; endLabel: string };
}

/**
 * 全局字号的文案。设置 › 通用 › 字体大小 与顶部栏布局下拉的字号拖动条都从这里取，
 * 两处显示必然一致。
 */
export function useFontSizeLabel(): FontSizeLabels {
  const { t } = useTranslation("settings");
  const defaultMark = t("general.font.sizeDefault");
  const label = (key: FontSizeKey) => {
    const step = t("general.font.sizeStep", { n: fontSizeStepNumber(key) });
    return key === DEFAULT_FONT_SIZE ? `${step} · ${defaultMark}` : step;
  };
  return Object.assign(label, {
    defaultMark,
    ends: {
      startLabel: t("general.font.sizeSmaller"),
      endLabel: t("general.font.sizeLarger"),
    },
  });
}
