/**
 * 流式代码块判定：当前渲染的代码块是不是流式在写块里尚未闭合的那个围栏，是的话该显示什么。
 *
 * 是否未闭合以 x-markdown 给 `<code>` 标的 `streamStatus === "loading"` 为准：它和代码块正文出自
 * 同一次解析。`openStreamingFence`（`ChatMarkdown` 按最新文本算出、经 `StreamingOpenFenceContext`
 * 下发）比 XMarkdown 实际渲染的内容早一次提交，拿正文去比会逐帧错开，只用它确认「在流式在写块里」
 * 和取文件名。
 * 普通代码块显示"正在编写"指示条；图表块显示骨架占位，闭合后才解析，避免逐帧解析半截 JSON。
 */
import React from "react";
import { StreamingCodeIndicator } from "../../../components/Chat/StreamingCodeIndicator";
import type { OpenFence } from "../render-window/streamingMarkdownBlocks";
import { ChartSkeleton } from "./ChartBlock.lazy";
import { CHART_FENCE_LANGUAGE } from "./constants";

const CHART_CLASS_TOKEN = `language-${CHART_FENCE_LANGUAGE}`;
const CODE_TAG = "code";

/** 代码块 className 是否标着 ```stabledge-chart（marked 输出 `language-<info 首词>`）。 */
export function isChartFence(className: unknown): boolean {
  return typeof className === "string" && className.split(/\s+/).includes(CHART_CLASS_TOKEN);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** `domNode` 是 x-markdown 解析出的 `<pre>` 节点；它的 `<code>` 子节点标着图表语言时为真。 */
export function wrapsChartFence(domNode: unknown): boolean {
  if (!isRecord(domNode) || !Array.isArray(domNode.children)) return false;
  return domNode.children.some(
    (child: unknown) =>
      isRecord(child) &&
      child.name === CODE_TAG &&
      isRecord(child.attribs) &&
      isChartFence(child.attribs.class),
  );
}

/** 不在流式在写块里时为 null。 */
export const StreamingOpenFenceContext = React.createContext<OpenFence | null>(null);

/**
 * 调用方已确认代码块未闭合（`streamStatus === "loading"`）时调用：在流式在写块里返回占位元素，
 * 否则 null（编辑器预览、公告等非流式场景照常渲染）。
 */
export function streamingFenceView(
  isChart: boolean,
  openFence: OpenFence | null,
): React.ReactElement | null {
  if (openFence === null) return null;
  if (isChart) return React.createElement(ChartSkeleton);
  return React.createElement(StreamingCodeIndicator, { fence: openFence });
}
