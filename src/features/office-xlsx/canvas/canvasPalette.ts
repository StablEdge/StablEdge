/**
 * 画布配色对象的字段（读取与刷新见 `canvasTheme`，高对比配色见 `polish/forcedColorsPalette`）。
 *
 * 叶子模块：`canvasTheme` 与 `forcedColorsPalette` 都用它，放在这里断开两者之间的模块循环。
 */
export type XlsxCanvasPalette = {
  /** 格子区（纸面）底色、默认字色、网格线。 */
  background: string;
  text: string;
  gridline: string;
  /** 表头里的分隔线（跟主题）。 */
  headerGridline: string;
  headerBackground: string;
  headerText: string;
  headerSelectedBackground: string;
  headerSelectedText: string;
  selectionFill: string;
  selectionText: string;
  activeBorder: string;
  activeBorderPx: number;
  fillHandle: string;
  marquee: string;
  /** 公式引用框颜色，按顺序循环。 */
  refColors: string[];
  objectHandle: string;
  /** 是否画文件里的填充色、条件格式底色（高对比时为 false）。 */
  drawCellFills: boolean;
  drawDataBars: boolean;
};
