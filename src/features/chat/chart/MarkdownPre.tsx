/**
 * Markdown 代码块外层的 `<pre>`。```stabledge-chart 围栏渲染成图表卡片，不能再套 `<pre>`：
 * `<pre>` 自带等宽字体和 pre-wrap，x-markdown 还用 `.x-markdown pre td / th` 清掉单元格的
 * 内边距、分隔线和对齐，图表的「表」视图会和正文表格长得不一样。普通代码块照旧输出 `<pre>`。
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { wrapsChartFence } from "./streamingCodeFence";

type MarkdownPreProps = ComponentPropsWithoutRef<"pre"> & {
  domNode?: unknown;
  streamStatus?: unknown;
  children?: ReactNode;
};

export function MarkdownPre({
  domNode,
  streamStatus: _streamStatus,
  children,
  className,
  ...rest
}: MarkdownPreProps) {
  if (wrapsChartFence(domNode)) return <>{children}</>;
  return (
    <pre {...rest} className={className || undefined}>
      {children}
    </pre>
  );
}
