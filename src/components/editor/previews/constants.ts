/** 大 Markdown 预览分块渲染（progressiveMarkdown.ts）的阈值与时间片。 */

/** 每块的目标字符数：累计到它之后，才在下一个可以安全切开的空行处切块。 */
export const PROGRESSIVE_CHUNK_CHARS = 3000;
/** 小于它的文档整篇一次渲染，不分块。 */
export const PROGRESSIVE_MIN_CHARS = 8000;

/**
 * 每帧留给分块渲染的主线程时间（ms）。一帧约 16.7ms，留一半给样式、布局、绘制和输入。
 * 按上一批实际耗时换算下一帧能放几块，块很便宜时一帧放多块，30 万字的文档不再一帧一块地拖。
 */
export const PROGRESSIVE_FRAME_BUDGET_MS = 8;
/** 每帧块数相对上一批最多放大的倍数：一次偶然很快的测量不至于让下一帧一口气放进太多块。 */
export const PROGRESSIVE_MAX_STEP_GROWTH = 4;
/** 每批至少放一块；首块随挂载立即渲染，步长也从它起算。 */
export const PROGRESSIVE_MIN_STEP = 1;
/** 量到的耗时低于它（含 0）时按它算，免得除以 0 或把步长一下放得太大（ms）。 */
export const PROGRESSIVE_MIN_COST_MS = 0.5;
/**
 * 一批块提交后迟迟看不到它们出现在 DOM 里（例如渲染出错被兜底替换）时，最多等这么久（ms）
 * 就当作已落地、继续下一批，免得分块推进卡死。
 */
export const PROGRESSIVE_STALL_MS = 250;

/** 内部空行处不能切开的 HTML 容器标签（切开后开闭标签落在两个渲染根里，结构会被浏览器补全打乱）。 */
export const PROGRESSIVE_HTML_CONTAINER_TAGS = [
  "details",
  "div",
  "section",
  "figure",
  "table",
  "blockquote",
] as const;
