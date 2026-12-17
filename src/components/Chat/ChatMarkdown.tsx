/**
 * 对话正文 / 思考的 Markdown 渲染。
 *
 * 流式时按定稿块切分（`splitStreamingMarkdown`）：已写完的块按原文 memo，后续合帧
 * 不再解析；只有末尾在写块走 XMarkdown 的流式模式。XMarkdown 流式模式对每个新增
 * 字符都会重扫整段文本判断是否在代码块里，不切分时单帧成本随回答长度平方增长。
 * 文字按帧放出（`useStreamingReveal`），在写块的淡入动画让每帧新出的字逐个浮现。
 * 非流式且已放完时整段一次解析，与切分前的最终排版一致。
 */
import { memo, useMemo, useRef } from "react";
import { XMarkdown } from "@ant-design/x-markdown";
import {
  openStreamingFence,
  splitStreamingMarkdown,
  type StreamingMarkdownSplit,
} from "../../features/chat/render-window/streamingMarkdownBlocks";
import { chatMarkdownConfig } from "../../features/chat/markdown-links/chatMarkdownConfig";
import { LiveMarkdownBlockContext } from "../../features/chat/markdown-links/liveMarkdownBlock";
import { STREAMING_MARKDOWN_CONFIG } from "./constants";
import {
  chatMarkdownComponents,
  markdownDomPurifyConfig,
  StreamingOpenFenceContext,
} from "./markdownConfig";
import { useStreamingReveal } from "./useStreamingReveal";

const FrozenMarkdownBlock = memo(function FrozenMarkdownBlock({ content }: { content: string }) {
  return (
    <XMarkdown
      content={content}
      components={chatMarkdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
      config={chatMarkdownConfig}
    />
  );
});

function StreamingChatMarkdown({ content }: { content: string }) {
  const previousRef = useRef<StreamingMarkdownSplit | null>(null);
  const split = useMemo(() => splitStreamingMarkdown(content, previousRef.current), [content]);
  previousRef.current = split;
  const openFence = useMemo(() => openStreamingFence(split.live), [split.live]);
  return (
    <div className="sd-md-blocks">
      {split.frozen.map((block, index) => (
        <FrozenMarkdownBlock key={index} content={block} />
      ))}
      {/* 定稿时在写块换新实例：XMarkdown 的淡入按文本节点位置复用，旧实例会把上一块的
          文字在新块位置上残留一帧，并让新块已显示的字从透明重播。 */}
      <StreamingOpenFenceContext.Provider value={openFence}>
        <LiveMarkdownBlockContext.Provider value>
          <XMarkdown
            key={split.frozen.length}
            content={split.live}
            components={chatMarkdownComponents}
            dompurifyConfig={markdownDomPurifyConfig}
            config={chatMarkdownConfig}
            streaming={STREAMING_MARKDOWN_CONFIG}
          />
        </LiveMarkdownBlockContext.Provider>
      </StreamingOpenFenceContext.Provider>
    </div>
  );
}

export function ChatMarkdown({ content, streaming }: { content: string; streaming?: boolean }) {
  const { text, revealing } = useStreamingReveal(content, Boolean(streaming));
  if (revealing) return <StreamingChatMarkdown content={text} />;
  return (
    <XMarkdown
      content={content}
      components={chatMarkdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
      config={chatMarkdownConfig}
    />
  );
}
