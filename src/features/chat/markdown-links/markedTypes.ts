import type { XMarkdownProps } from "@ant-design/x-markdown";

/**
 * 取 XMarkdown 自带 marked（15.x）的类型，而不是根目录的 marked 16：两者 Token 类型
 * 有细微差别，扩展最终交给 XMarkdown 内部那份 marked 执行。
 */
export type MarkedConfig = NonNullable<XMarkdownProps["config"]>;
export type MarkedExtension = NonNullable<MarkedConfig["extensions"]>[number];
type TokenizerFn = Extract<MarkedExtension, { tokenizer: unknown }>["tokenizer"];
export type MarkedTokenizerThis = ThisParameterType<TokenizerFn>;
export type MarkedToken = NonNullable<ReturnType<TokenizerFn>>;
