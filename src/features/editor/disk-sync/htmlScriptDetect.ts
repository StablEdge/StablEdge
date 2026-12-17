/**
 * 页面需不需要脚本运行环境（Q186-A1）：内嵌预览的 sandbox 不执行脚本，带脚本或外部库的
 * 页面改用浏览器标签预览。
 */
import { HTML_EXTERNAL_SCRIPT_SRC_RE, HTML_SCRIPT_TAG_RE } from "./constants";

/** 页面为什么需要脚本：没有 / 有脚本 / 从外部地址引库。 */
export const HTML_SCRIPT_NEED = {
  NONE: "none",
  SCRIPT: "script",
  EXTERNAL_LIBRARY: "external-library",
} as const;
export type HtmlScriptNeed = (typeof HTML_SCRIPT_NEED)[keyof typeof HTML_SCRIPT_NEED];

/** 判定页面的脚本需求；外部库优先（它同时也是脚本）。 */
export function detectHtmlScriptNeed(html: string): HtmlScriptNeed {
  if (HTML_EXTERNAL_SCRIPT_SRC_RE.test(html)) return HTML_SCRIPT_NEED.EXTERNAL_LIBRARY;
  if (HTML_SCRIPT_TAG_RE.test(html)) return HTML_SCRIPT_NEED.SCRIPT;
  return HTML_SCRIPT_NEED.NONE;
}

/** 页面带脚本或引用了外部库。 */
export function htmlNeedsScriptRuntime(html: string): boolean {
  return detectHtmlScriptNeed(html) !== HTML_SCRIPT_NEED.NONE;
}
