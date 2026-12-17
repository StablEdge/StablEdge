/**
 * 助手轮各段的渲染（从 `AssistantTurnBody` 拆出）：探索折叠的分组 + 各类段的卡片。
 *
 * 返回带 key 的节点数组而不是组件：流式中的平铺列表与结束后的「执行过程」折叠由同一套
 * key 拼成，结尾正文等折叠外的段在切换时原样复用，不会重挂、重新解析 Markdown。
 */
import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { ClipboardCheck } from "../../../shared/ui/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import type { RevisePlanHandler, StoredPlan } from "../../../entities/chat/planTypes";
import type { ApprovalScope } from "../../../entities/chat/types";
import {
  MarkdownErrorBoundary,
  chatMarkdownComponents,
  markdownDomPurifyConfig,
} from "../../../components/Chat/markdownConfig";
import { chatMarkdownConfig } from "../markdown-links/chatMarkdownConfig";
import {
  TodoListCard,
  AskQuestionCard,
  ToolPermissionCard,
  ToolCallBlock,
  WorkerGroupCard,
  CompactStatusCard,
  CompactDoneCard,
  RecoverableModelFailureCard,
} from "../../../components/Chat/chatCards";
import {
  ChatTaskCardHeader,
  ChatTaskCardShell,
} from "../../../components/Chat/chatCards/ChatTaskCardShell";
import { ChatTaskDraftCard } from "../../task/chat/ChatTaskDraftCard";
import { AnchoredPlanCard } from "./AnchoredPlanCard";
import {
  AssistantThinkingBlock,
  RedactedThinkingNotice,
  ExplorationAccordion,
  isExplorationAllowedText,
  isExplorationCandidate,
  isExplorationScanPart,
  isExplorationToolPart,
  type RenderPart,
} from "../../../components/Chat/MessageRenderBlocks";
import { WindowedAssistantOutput } from "../render-window/WindowedAssistantOutput";
import { PlanDockAnchor } from "../todos/PlanDockAnchor";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_CLASS,
  CHAT_BLOCK_ICON_SIZE,
} from "../surface/chatSurfaceStyles";
import { PART_ENTER_CLASS, PART_WRAPPER_CLASS } from "./constants";
import { cardAnchorProps, type ToolPermissionPart } from "./cardRevealAnchor";
import { NoticePartNode } from "../model-failover/FailoverNotices";
import { THINKING_REDACTED_PART_TYPE } from "../../../entities/chat/thinkingBlocks";
import { ARTIFACT_IMAGE_PART_TYPE } from "../../../entities/chat/artifactImagePart";
import { ArtifactImageBlock } from "../artifact-image/ArtifactImageBlock";

export interface AssistantPartCallbacks {
  onSubmitQuestion?: (questionId: string, answer: string) => void;
  /** 提问失效后仍可作答，由 `onSubmitQuestion` 把回答改作新消息发出。 */
  canForwardExpiredAnswer?: boolean;
  onApproveTool?: (
    approvalId: string,
    approved: boolean,
    toolName: string,
    scope?: ApprovalScope,
  ) => void;
  onExecutePlan?: (
    turnId: string,
    plan: StoredPlan,
    answeredQuestions?: Record<string, string>,
  ) => void;
  onRevisePlan?: RevisePlanHandler;
  onResumeModelFailure?: (modelKey: string) => void;
}

export interface AssistantPartContext extends AssistantPartCallbacks {
  turnId: string;
  /** 所在对话；插件暂停的「继续」卡片要它校验归属，不知道时不挂卡片。 */
  threadId?: string | null;
  t: TFunction<"chat">;
  isStreaming: boolean;
  /** 轮次已确定结束：没有结果的工具调用显示「已中断」（见 `getToolStatus`）。 */
  turnEnded?: boolean;
  /** 本轮最后一段的 seqNo：探索折叠含它即视为进行中。 */
  lastPartSeqNo: number | undefined;
  /** 正在流式写入的文本段（思考 / 正文）；没有则为 null。 */
  lastTextSeqNo: number | null;
  hidePinnedPlan: boolean;
  dockedTodoSeqNo: number | null;
  selectedModelKey: string;
  /**
   * 夹在探索工具之间的说明文字是否并入探索折叠。流式中不并：文字先在外面显示，等下一个
   * 工具到来再被吸进折叠，正在读的内容会突然消失。
   */
  absorbNarration: boolean;
  /** seqNo 大于它的段淡入（见 `usePartEnterBaseline`）；不淡入时为 Infinity。 */
  enterAfterSeqNo: number;
}

function renderPermission(part: ToolPermissionPart, ctx: AssistantPartContext) {
  // 段上的卡片字段原样交给卡片：新增字段只改 renderTurnsMetaParts 与卡片 props。
  const { type: _type, seqNo: _seqNo, anchorSegmentId: _anchor, ...card } = part;
  const { approvalId, toolName } = card;
  return (
    <ToolPermissionCard
      {...card}
      onApprove={(approved, scope) => ctx.onApproveTool?.(approvalId, approved, toolName, scope)}
    />
  );
}

/** 单个非探索段的卡片；没有可显示内容时返回 null。 */
function renderSinglePart(part: RenderPart, ctx: AssistantPartContext): ReactNode {
  const { t, turnId } = ctx;
  switch (part.type) {
    case "tool_call":
      return (
        <ToolCallBlock calls={part.toolCalls} turnEnded={ctx.turnEnded} threadId={ctx.threadId} />
      );
    case "plan":
      if (ctx.hidePinnedPlan) return <PlanDockAnchor plan={part.plan} />;
      return (
        <AnchoredPlanCard
          plan={part.plan}
          onExecute={(plan, aq) => ctx.onExecutePlan?.(turnId, plan, aq)}
          onRevise={(plan, instruction, aq) => ctx.onRevisePlan?.(plan, instruction, aq)}
        />
      );
    case "worker_group":
      return <WorkerGroupCard data={part.workerGroup} turnId={turnId} />;
    case "todo_list":
      if (part.seqNo === ctx.dockedTodoSeqNo) return null;
      return <TodoListCard todos={part.todos} turnEnded={ctx.turnEnded} />;
    case "ask_question":
      return (
        <AskQuestionCard
          questionId={part.questionId}
          question={part.question}
          options={part.options}
          allowMultiple={part.allowMultiple}
          questions={part.questions}
          answer={part.answer}
          answerExpired={part.answerExpired}
          answerForwarded={part.answerForwarded}
          canForwardExpired={ctx.canForwardExpiredAnswer}
          timeoutSeconds={part.timeoutSeconds}
          timeoutCategory={part.timeoutCategory}
          source={part.source}
          onSubmit={(questionId, answer) => ctx.onSubmitQuestion?.(questionId, answer)}
        />
      );
    case "tool_permission":
      return renderPermission(part, ctx);
    case "harness_summary":
      return (
        <ChatTaskCardShell>
          <ChatTaskCardHeader
            icon={<ClipboardCheck size={CHAT_BLOCK_ICON_SIZE} className={CHAT_BLOCK_ICON_CLASS} />}
            title={t("harness.summaryTitle")}
            trailing={<StatusTag tone="ok">{t("tool.status.done")}</StatusTag>}
            className="select-none"
          />
          <div className={CHAT_BLOCK_BODY_PAD_CLASS}>
            <MarkdownErrorBoundary
              resetKey={part.content}
              fallback={<div className="whitespace-pre-wrap">{part.content}</div>}
            >
              <XMarkdown
                content={part.content}
                components={chatMarkdownComponents}
                dompurifyConfig={markdownDomPurifyConfig}
                config={chatMarkdownConfig}
              />
            </MarkdownErrorBoundary>
          </div>
        </ChatTaskCardShell>
      );
    case "task_draft":
      return <ChatTaskDraftCard threadId={part.threadId} segmentId={part.segmentId} />;
    case ARTIFACT_IMAGE_PART_TYPE:
      return <ArtifactImageBlock paths={part.paths} />;
    case "compact_marker":
      return (
        <CompactDoneCard
          tokensBefore={part.tokensBefore}
          tokensAfter={part.tokensAfter}
          messagesCompacted={part.messagesCompacted}
          messagesBefore={part.messagesBefore}
          background={part.background}
          messagesRetained={part.messagesRetained}
        />
      );
    case "compact_status":
      return <CompactStatusCard {...part} turnEnded={ctx.turnEnded} />;
    case "recoverable_model_failure":
      return (
        <RecoverableModelFailureCard
          modelKey={part.modelKey}
          safeMessage={part.safeMessage}
          selectedModelKey={ctx.selectedModelKey}
          onResume={ctx.onResumeModelFailure}
        />
      );
    case "model_failover":
    case "network_wait":
    case "output_limit":
      return <NoticePartNode part={part} threadId={ctx.threadId} />;
    case "thinking":
      if (!part.content) return null;
      return (
        <div className="sd-prose text-fg">
          <AssistantThinkingBlock
            content={part.content}
            isThinking={part.seqNo === ctx.lastTextSeqNo}
          />
        </div>
      );
    case THINKING_REDACTED_PART_TYPE:
      return (
        <div className="sd-prose text-fg">
          <RedactedThinkingNotice />
        </div>
      );
    case "output":
      if (!part.content) return null;
      return (
        <WindowedAssistantOutput
          rowKey={`${turnId}-${part.type}-${part.seqNo}`}
          content={part.content}
          streaming={part.seqNo === ctx.lastTextSeqNo}
          segmentId={part.segmentId}
        />
      );
  }
}

/** 稳定 key：与拆分前 `AssistantTurnBody` 的 key 一致，避免升级后整轮重挂。 */
function partKey(part: RenderPart): string {
  switch (part.type) {
    case "tool_call":
      return `tool-${part.seqNo}`;
    case "worker_group":
      return `wg-${part.seqNo}`;
    case "todo_list":
      return `todo-${part.seqNo}`;
    case "ask_question":
      return `aq-${part.seqNo}`;
    case "tool_permission":
      return `perm-${part.seqNo}`;
    case "harness_summary":
      return `harness-summary-${part.seqNo}`;
    case "task_draft":
      return `task-draft-${part.segmentId}`;
    case "compact_marker":
      return `compact-${part.seqNo}`;
    case "compact_status":
      return `compact-status-${part.seqNo}`;
    case "recoverable_model_failure":
      return `recoverable-model-failure-${part.seqNo}`;
    default:
      return `${part.type}-${part.seqNo}`;
  }
}

/**
 * 从 `index` 起收集一个探索折叠；不成组（没有探索工具）时返回 null。
 *
 * 流式中（`absorbNarration=false`）折叠只从探索工具起头：工具之前的思考已作为独立思考块
 * 显示，若等工具到来再把它吸进折叠，思考块会被卸载、换成收起的「探索中」，正在读的思考就
 * 凭空消失。
 */
function collectExploration(
  parts: readonly RenderPart[],
  index: number,
  absorbNarration: boolean,
): RenderPart[] | null {
  const head = parts[index];
  if (!isExplorationCandidate(head)) return null;
  if (!absorbNarration && !isExplorationToolPart(head)) return null;
  const belongs = absorbNarration ? isExplorationScanPart : isExplorationCandidate;
  const group: RenderPart[] = [];
  for (let i = index; i < parts.length && belongs(parts[i]); i += 1) group.push(parts[i]);
  while (group.length > 0 && isExplorationAllowedText(group[group.length - 1])) group.pop();
  return group.some(isExplorationToolPart) ? group : null;
}

export function renderAssistantParts(
  parts: readonly RenderPart[],
  ctx: AssistantPartContext,
): ReactNode[] {
  const wrapperClass = (seqNo: number) =>
    seqNo > ctx.enterAfterSeqNo ? `${PART_WRAPPER_CLASS} ${PART_ENTER_CLASS}` : PART_WRAPPER_CLASS;
  const nodes: ReactNode[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const group = collectExploration(parts, index, ctx.absorbNarration);
    if (group) {
      index += group.length - 1;
      const isExploring = ctx.isStreaming && group.some((item) => item.seqNo === ctx.lastPartSeqNo);
      nodes.push(
        <div key={`explore-${group[0].seqNo}`} className={wrapperClass(group[0].seqNo)}>
          <div className="sd-prose text-fg">
            <ExplorationAccordion
              parts={group}
              isExploring={isExploring}
              activeSeqNo={ctx.lastTextSeqNo}
              turnEnded={ctx.turnEnded}
            />
          </div>
        </div>,
      );
      continue;
    }
    const node = renderSinglePart(part, ctx);
    if (node === null) continue;
    // 提问卡、确认卡外层挂定位锚点：提醒条「查看」与镜像定位按段 id 滚到这张卡。
    nodes.push(
      <div key={partKey(part)} className={wrapperClass(part.seqNo)} {...cardAnchorProps(part)}>
        {node}
      </div>,
    );
  }
  return nodes;
}
