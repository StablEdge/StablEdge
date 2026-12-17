/**
 * Markdown 渲染态「改动定位」的常量：对话里点 Agent 改过的 .md 文件后，预览滚到改动行并闪烁。
 * 闪烁时长与滚动停靠比例沿用备注定位（markdown-annotations/constants.ts），两处观感一致。
 */

/** 拿目标行渲染后文字的前这么多字去 DOM 里找：整行常因行内语法差异对不上，开头短片段更稳。 */
export const REVEAL_PROBE_CHARS = 32;

/**
 * 等正文渲染出文字的最长时间。XMarkdown 异步渲染、文件内容也可能还在读，
 * 超时仍没有文字就放弃这次定位，不再一直挂着观察器。
 */
export const REVEAL_WAIT_TIMEOUT_MS = 5000;

/** 遍历 DOM 建索引时整棵跳过的子树：脚本 / 样式不是正文，KaTeX 的 MathML 会把公式源码再写一遍。 */
export const REVEAL_SKIP_SELECTOR = "script, style, .katex-mathml";

/** 图片在扁平索引里没有文本偏移，用这个值标记「整张图片」。 */
export const REVEAL_IMAGE_OFFSET = -1;

/** 图片元素的 tagName：源码里 `![alt](src)` 压平后留下 alt，DOM 侧也把 alt 记进索引才对得上。 */
export const REVEAL_IMAGE_TAG = "IMG";
