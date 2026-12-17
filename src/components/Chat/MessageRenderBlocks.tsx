import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Think } from "@ant-design/x";
import { EyeOff } from "../../shared/ui/icons";
import { THINKING_REDACTED_PART_TYPE } from "../../entities/chat/thinkingBlocks";
import type { RenderTurn } from "../../stores/chatStore";
import { EXPLORATION_CONTENT_CLASS } from "./constants";
import { isExplorationToolPart, mergeAdjacentExplorationToolParts } from "./explorationToolPart";
import { MarkdownErrorBoundary } from "./markdownConfig";
import { ChatMarkdown } from "./ChatMarkdown";
import { ToolCallBlock } from "./chatCards";
import { CollapsibleToolCallGroup } from "./chatCards/ToolCallCards";
import { ThinkingTailPreview } from "./ThinkingTailPreview";
import { Collapse } from "../../shared/ui/Collapse";
import { useLazyMount } from "../../features/chat/turn-fold/useLazyMount";
import {
  useHeldWhileStreaming,
  useTurnStreaming,
} from "../../features/chat/turn-fold/useHeldWhileStreaming";
import { countFoldThinking, countFoldToolCalls } from "../../features/chat/turn-fold/foldPlan";
import { partSegmentIds, useOnFindHit } from "../../features/conversation-find/useFindRevealHit";

export type RenderPart = RenderTurn["parts"][number];

/**
 * 流式期间的错误边界复位依据：恒定值意味着"这一帧渲染失败就先退化，别逐帧重试"。
 * 流结束后调用方改传最终内容，边界复位再渲一次——半截 markdown 造成的失败到此恢复。
 */
const STREAMING_RESET_KEY = "streaming";

export const AssistantOutputBlock = memo(function AssistantOutputBlock({
  content,
  streaming,
  segmentId,
}: {
  content: string;
  streaming?: boolean;
  segmentId?: string;
}) {
  return (
    <div className="sd-prose leading-relaxed text-fg" data-conversation-find-segment={segmentId}>
      <MarkdownErrorBoundary
        resetKey={streaming ? STREAMING_RESET_KEY : content}
        fallback={<div className="whitespace-pre-wrap">{content}</div>}
      >
        <ChatMarkdown content={content} streaming={streaming} />
      </MarkdownErrorBoundary>
    </div>
  );
});

function ThinkingMarkdownBlock({
  content,
  loading,
  idleTitle,
  loadingTitle,
}: {
  content: string;
  loading: boolean;
  idleTitle: string;
  loadingTitle: string;
}) {
  // 默认收起（进行中看预览，结束后只留标题）；用户点开后不随思考结束自动收回，
  // 否则下一步工具一到，正在读的思考就被收走。
  const [expanded, setExpanded] = useState(false);
  const contentMounted = useLazyMount(expanded);
  // 思考结束时预览不收：轮次还在流式就保留到结束，贴底时整轮不会因此变矮（见 useHeldWhileStreaming）。
  const previewOpen = useHeldWhileStreaming(loading, useTurnStreaming());

  return (
    <>
      <Think
        loading={loading}
        title={loading ? loadingTitle : idleTitle}
        expanded={expanded}
        onExpand={setExpanded}
        blink={loading}
      >
        {contentMounted && (
          <MarkdownErrorBoundary
            resetKey={loading ? STREAMING_RESET_KEY : content}
            fallback={<div className="whitespace-pre-wrap">{content}</div>}
          >
            <ChatMarkdown content={content} streaming={loading} />
          </MarkdownErrorBoundary>
        )}
      </Think>
      <Collapse open={previewOpen && !expanded}>
        <ThinkingTailPreview content={content} />
      </Collapse>
    </>
  );
}

export function AssistantThinkingBlock({
  content,
  isThinking,
}: {
  content: string;
  isThinking: boolean;
}) {
  const { t } = useTranslation("chat");

  return (
    <ThinkingMarkdownBlock
      content={content}
      loading={isThinking}
      idleTitle={t("tool.thinking")}
      loadingTitle={t("tool.thinkingActive")}
    />
  );
}

/** 占位的测试锚点。 */
export const REDACTED_THINKING_TEST_ID = "thinking-redacted";
const REDACTED_THINKING_ICON_SIZE = 14;

/**
 * 上游隐藏的思考（redacted_thinking）：只有不透明密文，没有可展开的内容，所以是一行静态
 * 占位而不是可展开的思考框。
 */
export function RedactedThinkingNotice() {
  const { t } = useTranslation("chat");
  return (
    <div
      className="flex select-none items-center gap-1.5 text-caption text-fg-muted"
      data-testid={REDACTED_THINKING_TEST_ID}
    >
      <EyeOff size={REDACTED_THINKING_ICON_SIZE} className="shrink-0" aria-hidden />
      <span>{t("tool.thinkingRedacted")}</span>
    </div>
  );
}

// 判定挪到纯模块（手机随行也要用，且不能拖上渲染组件）；这里转出，原有引用不变。
export { isExplorationToolPart };

/** 能开启 / 延续探索折叠的段：思考或探索类工具（过程中的说明文字不算）。 */
export function isExplorationCandidate(part: RenderPart): boolean {
  return (
    part.type === "thinking" ||
    part.type === THINKING_REDACTED_PART_TYPE ||
    isExplorationToolPart(part)
  );
}

export function isExplorationAllowedText(
  part: RenderPart,
): part is RenderPart & { type: "output"; content: string; seqNo: number } {
  return part.type === "output";
}

export function isExplorationScanPart(part: RenderPart): boolean {
  return isExplorationCandidate(part) || isExplorationAllowedText(part);
}

/** 展开的探索折叠里的一段推理：进行中自动展开，流式中结束也不自动收回（理由同思考预览）。 */
function ExplorationReasoning({ content, loading }: { content: string; loading: boolean }) {
  const { t } = useTranslation("chat");
  const autoExpanded = useHeldWhileStreaming(loading, useTurnStreaming());
  return (
    <CollapsibleToolCallGroup
      title={loading ? t("tool.reasoningActive") : t("tool.reasoning")}
      autoExpanded={autoExpanded}
    >
      <MarkdownErrorBoundary
        resetKey={loading ? STREAMING_RESET_KEY : content}
        fallback={<div className="whitespace-pre-wrap">{content}</div>}
      >
        <ChatMarkdown content={content} streaming={loading} />
      </MarkdownErrorBoundary>
    </CollapsibleToolCallGroup>
  );
}

export function ExplorationAccordion({
  parts,
  isExploring,
  activeSeqNo,
  turnEnded = false,
}: {
  parts: RenderPart[];
  isExploring: boolean;
  activeSeqNo: number | null;
  /** 所在轮次已结束：没有结果的工具调用显示「已中断」。 */
  turnEnded?: boolean;
}) {
  const { t } = useTranslation("chat");
  // 同思考块：用户点开后不随探索结束自动收回。
  const [expanded, setExpanded] = useState(false);
  const contentMounted = useLazyMount(expanded);
  // 对话内查找命中折叠里的说明文字时自动展开。
  useOnFindHit(partSegmentIds(parts), () => setExpanded(true));

  // 预览取整组文字按序拼接：只会在末尾追加，换步（文字 ↔ 工具）时不清空、不变矮；
  // 出现后在轮次流式期间一直保留，不随每一步开合（见 useHeldWhileStreaming）。
  const previewContent = parts
    .map((part) => (part.type === "thinking" || part.type === "output" ? part.content.trim() : ""))
    .filter(Boolean)
    .join("\n");
  const previewOpen = useHeldWhileStreaming(isExploring && !!previewContent, useTurnStreaming());
  const toolCount = countFoldToolCalls(parts);
  const thinkingCount = countFoldThinking(parts);
  // 探索结束收起后标题带上摘要，让「流式时看到的很多步」与折叠后的一项对得上。
  const doneTitle =
    toolCount > 0 || thinkingCount > 0
      ? t("tool.exploreSummary", { tools: toolCount, thinking: thinkingCount })
      : t("tool.explore");

  return (
    <>
      <Think
        loading={isExploring}
        title={isExploring ? t("tool.exploring") : doneTitle}
        expanded={expanded}
        onExpand={setExpanded}
        blink={isExploring}
      >
        <div className={EXPLORATION_CONTENT_CLASS}>
          {contentMounted &&
            mergeAdjacentExplorationToolParts(parts).map((part) => {
              if (part.type === "thinking") {
                return (
                  <ExplorationReasoning
                    key={`explore-thinking-${part.seqNo}`}
                    content={part.content}
                    loading={Boolean(isExploring && part.seqNo === activeSeqNo)}
                  />
                );
              }

              if (part.type === THINKING_REDACTED_PART_TYPE) {
                return <RedactedThinkingNotice key={`explore-thinking-redacted-${part.seqNo}`} />;
              }

              if (isExplorationToolPart(part)) {
                return (
                  <ToolCallBlock
                    key={`explore-tool-${part.seqNo}`}
                    calls={part.toolCalls}
                    turnEnded={turnEnded}
                  />
                );
              }

              if (isExplorationAllowedText(part)) {
                return (
                  <AssistantOutputBlock
                    key={`explore-output-${part.seqNo}`}
                    content={part.content}
                    streaming={Boolean(isExploring && part.seqNo === activeSeqNo)}
                    segmentId={part.segmentId}
                  />
                );
              }

              return null;
            })}
        </div>
      </Think>
      <Collapse open={previewOpen && !expanded}>
        <ThinkingTailPreview content={previewContent} />
      </Collapse>
    </>
  );
}
