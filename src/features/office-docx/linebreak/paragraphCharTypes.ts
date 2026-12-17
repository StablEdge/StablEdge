/**
 * 段落逐字量宽用的出处与段落字体类型。
 *
 * 叶子模块：`paragraphChars`（逐字量宽）与 `rubyChars`（注音）都用它，放在这里断开两者之间的模块循环。
 */
export type LbRunPart = "text" | "deleted";

/** 一个字在段落里的出处：run、正文 / 被删文字、码位序号。 */
export interface LbCharSource {
  runId: string;
  part: LbRunPart;
  index: number;
}

export interface LbParagraphFont {
  /** 段落 <p> 上的字体名与字号（主 run，已含页默认字体回退）：run 没写时继承它。 */
  fontFamily: string | null | undefined;
  sizeHalfPt: number | null | undefined;
  /**
   * 字符网格每个全角字的增量（pt；不在字符网格时为 0）。字符属性写了 snapToGrid=0 的字不加；
   * 段落属性的 snapToGrid=0 只关行网格，字照加（y48：宋体 / 微软雅黑 × 10.5 / 14pt）。
   */
  gridExtraPt: number;
}
