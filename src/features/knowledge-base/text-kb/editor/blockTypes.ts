/**
 * 文本知识库编辑器的分块模型。
 *
 * 一篇文档 = `leading`（首块之前的空行）+ 若干块；每块记住自己在原文里的 `source`
 * 和到下一块之间的分隔 `after`。未编辑的块按 `source` 原样写回，因此
 * 「读入 → 不修改 → 写出」逐字节一致（方案门禁 G3）。
 */

/** 正文允许的标题级别：`###` 章节到 `######` 段落标题（方案 2.1、3.2）。 */
export type EditableHeadingLevel = 3 | 4 | 5 | 6;

export type BlockKind = "heading" | "paragraph" | "list" | "code" | "raw";

interface BlockBase {
  id: string;
  /** 原文片段（不含末尾换行）；新建的块为空串。 */
  source: string;
  /** 到下一块之间的原文分隔（换行与空行）；末块为文件尾部的换行。 */
  after: string;
  /** 被用户改过（含新建）：写回时按模型重新生成，不再使用 `source`。 */
  edited: boolean;
}

export interface HeadingBlock extends BlockBase {
  kind: "heading";
  /** 1～6；1、2 级不允许由编辑器产生，原文里出现时整块锁定为只读。 */
  level: number;
  /** 行内 Markdown。 */
  text: string;
}

export interface ParagraphBlock extends BlockBase {
  kind: "paragraph";
  text: string;
}

export interface ListBlock extends BlockBase {
  kind: "list";
  ordered: boolean;
  /** 列表项标记之前的空格数，决定嵌套层级。 */
  indent: number;
  /** 原标记，如 `-`、`*`、`3.`；新建项为空串，写回时取默认标记。 */
  marker: string;
  text: string;
}

export interface CodeBlock extends BlockBase {
  kind: "code";
  lang: string;
  code: string;
}

/** 编辑器不认识的语法（表格、引用、HTML、分隔线等）：只读展示，原样写回。 */
export interface RawBlock extends BlockBase {
  kind: "raw";
}

export type DocBlock = HeadingBlock | ParagraphBlock | ListBlock | CodeBlock | RawBlock;

export interface BlockDocument {
  leading: string;
  blocks: DocBlock[];
  /** 原文的换行符；新生成的内容沿用它。 */
  eol: string;
}

/** 编辑器工具栏里可切换的块样式。 */
export type BlockStyle =
  | { kind: "heading"; level: EditableHeadingLevel }
  | { kind: "paragraph" }
  | { kind: "list"; ordered: boolean }
  | { kind: "code" };
