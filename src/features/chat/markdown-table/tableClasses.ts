/**
 * 正文 Markdown 表格与图表「表」视图共用的表格样式。两处必须长得一样，只在这里改；
 * 单元格样式由 `MarkdownTableHeaderCell` / `MarkdownTableCell` 两个组件统一承担。
 */

/** 卡片外框：圆角描边、主题底色，内容按圆角裁切。 */
export const TABLE_FRAME_CLASS = "overflow-hidden rounded-lg border border-line bg-surface";

/** 卡片外框加上下外边距，用于单独成块的表格 / 图表。 */
export const TABLE_CARD_CLASS = `my-3 ${TABLE_FRAME_CLASS}`;

/** 内容超宽时横向滚动，而不是把列挤成一字一行。 */
export const TABLE_SCROLL_CLASS = "overflow-x-auto";

/**
 * 表格本体：正文字号、悬停整行变色、末行不画分隔线、没写对齐的表头靠左。
 * 最后一列表头的列宽竖线贴着卡片边框，隐藏掉，只留拖拽热区。
 *
 * x-markdown 自带 `.x-markdown table { display:block; width:max-content; max-width:100%; overflow:auto }`，
 * 会让表格按内容收窄、撑不满卡片，还把表格本身变成会裁切的滚动容器；这里用 important 改回真正的
 * 表格布局、不裁切，横向滚动只交给外层容器。
 *
 * 用分离边框（border-spacing 0）而不是合并边框：合并边框每条线一半压在相邻行里，125% / 150%
 * 缩放下半像素取整会把线吞掉，悬停行重绘底色时也会把压在行里的那半条线和卡片底边一起擦掉
 * （行线时有时无、表格底边被切）。分离后每条线完整属于自己的单元格，悬停底色也只画在单元格上。
 * x-markdown 的 `.x-markdown table:not(pre) { border-collapse: collapse }` 特异性高于单个工具类，
 * 所以分离边框也要加 important，否则实际算出来仍是合并边框。
 */
export const TABLE_CLASS =
  "!m-0 !table !max-w-none !overflow-visible min-w-full !border-separate border-spacing-0 text-body [&_tbody_tr:hover>td]:bg-surface-hover [&_tbody_tr:last-child_td]:border-b-0 [&_th:not([align])]:text-left [&_th:last-child>span]:after:hidden";
