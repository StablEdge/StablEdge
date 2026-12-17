import { createContext, useContext } from "react";

import type { DocxLayoutSettings } from "../../../generated/commands";
import { LB_DEFAULT_COMPAT_MODE } from "./constants";

/**
 * 文档级排版设置（settings.xml）。随文档下传（DocxPageRenderer 提供 context），
 * 不做模块级全局：同时打开的两份文档各用各的设置。
 */
export type DocxLayoutSettingsInput = DocxLayoutSettings | null | undefined;

const EMPTY_SETTINGS: DocxLayoutSettings = {};

export const DocxLayoutSettingsContext = createContext<DocxLayoutSettings>(EMPTY_SETTINGS);

export function useDocxLayoutSettings(): DocxLayoutSettings {
  return useContext(DocxLayoutSettingsContext);
}

/** null / undefined（老 worker、没有 settings.xml）按全缺省处理。 */
export function normalizeDocxLayoutSettings(settings: DocxLayoutSettingsInput): DocxLayoutSettings {
  return settings ?? EMPTY_SETTINGS;
}

const BREAK_DROPS_SPACE_BEFORE_COMPAT = 15;

/**
 * 带「段前分页」的段落（pageBreakBefore，或分页符在本段文字之前）排在页首时加不加段前：compatibilityMode 15 不加，
 * 12 / 14 / 不写都加（y35：段前 15pt / 自动 / 自动 + 30pt × 宋体仿宋 × 10.5 / 16pt，四种模式各一份）。
 */
export function docxBreakKeepsSpaceBefore(settings: DocxLayoutSettingsInput): boolean {
  return docxCompatMode(settings) < BREAK_DROPS_SPACE_BEFORE_COMPAT;
}

const COMPRESS_VALUES = new Set(["compressPunctuation", "compressPunctuationAndJapaneseKana"]);

export function docxCompatMode(settings: DocxLayoutSettingsInput): number {
  return settings?.compatMode ?? LB_DEFAULT_COMPAT_MODE;
}

/** 标点挤压只在 characterSpacingControl 写成 compressPunctuation* 时开（缺省 = doNotCompress）。 */
export function docxCompressPunctuation(settings: DocxLayoutSettingsInput): boolean {
  return COMPRESS_VALUES.has(settings?.characterSpacingControl ?? "");
}

/** 相邻标点挤压（Word「标点字距调整」）：只有写了 noPunctuationKerning 才关（r13）。 */
export function docxPunctuationKerning(settings: DocxLayoutSettingsInput): boolean {
  return settings?.noPunctuationKerning !== true;
}

/**
 * 行尾标点悬挂（段落 overflowPunct 之外的文档级条件）：compat 里写了 useAltKinsokuLineBreakRules 时 WPS 一律不悬挂，
 * 标点按禁则连同前一字推到下一行（y21：compat 12 / 14 / 15 × 两端 / 左对齐 × 「，。、；）」”」× 宋体仿宋 × 10.5 / 16pt；
 * doNotWrapTextWithPunct、doNotUseEastAsianBreakRules 单独写都不影响悬挂与禁则）。
 */
export function docxHangingPunctuation(settings: DocxLayoutSettingsInput): boolean {
  return settings?.useAltKinsokuLineBreakRules !== true;
}
