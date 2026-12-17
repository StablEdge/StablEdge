import { markdownMathConfig } from "../markdown-math/markdownMath";
import { barePathExtension } from "./barePath";
import { cjkUrlExtension } from "./cjkUrl";
import type { MarkedConfig } from "./markedTypes";

/**
 * 对话正文的 XMarkdown `config`：公式 + 网址遇中文截断 + 裸盘符路径。
 * 模块级常量：XMarkdown 按 `config` 引用 memo Parser，每次渲染新建对象会让在写块逐帧重建 marked。
 */
export const chatMarkdownConfig: MarkedConfig = {
  ...markdownMathConfig,
  extensions: [...(markdownMathConfig.extensions ?? []), cjkUrlExtension, barePathExtension],
};
