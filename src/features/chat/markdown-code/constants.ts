/**
 * 对话 Markdown 代码块的共享常量。
 */

/**
 * 块级代码没写语言时交给 CodeHighlighter 的兜底语言名：它在 `lang` 为空时只渲染纯 `<code>`，
 * 没有带复制按钮的标题栏。Prism 不认识的语言名按纯文本显示，不做分词。行内代码不用它。
 */
export const PLAIN_CODE_LANG = "text";
