/**
 * 网格四个窗格与容器内矩形（CSS 像素）的基础类型。
 *
 * 叶子模块：`gridTypes`（网格 props / API）与 `canvas/viewport`（视口几何）都用它，
 * 放在这里断开两者之间的模块循环。
 */
export type XlsxPane = "topLeft" | "top" | "left" | "main";
export type XlsxRect = { x: number; y: number; w: number; h: number };
export type XlsxPaneRect = XlsxRect & { pane: XlsxPane };
