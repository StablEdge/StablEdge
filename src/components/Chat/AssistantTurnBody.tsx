/**
 * Assistant 轮次正文渲染（纯展示）：thinking / 工具 / 探索折叠 / 问答 / 审批等。
 *
 * 从 `MessageBubble` 抽出，供对话页与 Task Builder 共用，避免两套渲染逻辑膨胀。
 * 交互（问答提交、工具审批、diff）一律经 props 回调注入，不直连 store。
 *
 * 流式中各段平铺、新段淡入；流式结束后，开头与结尾正文之间的执行过程收进「执行过程」
 * 大折叠（切分规则见 `features/chat/turn-fold/foldPlan`），收起时不挂载，减轻长对话的渲染压力。
 */
import { useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RenderTurn } from "../../stores/chatStore";
import { isExplorationScanPart, type RenderPart } from "./MessageRenderBlocks";
import { usePartRenderWindow } from "../../features/chat/render-window/usePartRenderWindow";
import { useDeferredTurnFold } from "../../features/chat/render-window/readingPosition";
import { Collapse } from "../../shared/ui/Collapse";
import {
  renderAssistantParts,
  type AssistantPartCallbacks,
  type AssistantPartContext,
} from "../../features/chat/turn-fold/assistantPartNodes";
import { buildTurnSegments, hasFoldSegment } from "../../features/chat/turn-fold/foldPlan";
import { TurnProcessFold } from "../../features/chat/turn-fold/TurnProcessFold";
import { usePartEnterBaseline } from "../../features/chat/turn-fold/usePartEnterBaseline";
import {
  TurnStreamingContext,
  useHeldWhileStreaming,
} from "../../features/chat/turn-fold/useHeldWhileStreaming";
import { partSegmentIds, useOnFindHit } from "../../features/conversation-find/useFindRevealHit";
import { dedupeArtifactImageTurn } from "../../features/chat/artifact-image/dedupeArtifactImages";

export interface AssistantTurnBodyProps extends AssistantPartCallbacks {
  turn: RenderTurn;
  isStreaming?: boolean;
  hidePinnedPlan?: boolean;
  /** 已显示在输入框上方进度条里的 todo 清单（按 seqNo），正文里不再重复渲染。 */
  dockedTodoSeqNo?: number | null;
  selectedModelKey?: string;
  /** 尚无可见内容且仍在流式时的占位（对话页用 StatusIndicator）。 */
  emptyStreamingFallback?: ReactNode;
  /** 结束后是否把执行过程收进大折叠；本身就是「过程」视图的调用方（如成员过程）关掉。 */
  foldProcess?: boolean;
  /**
   * `isStreaming` 确实反映这一轮是否在跑（对话页、任务生成器）时打开：不再流式却没有结果的工具
   * 调用显示「已中断」。拿不到轮次状态的调用方（成员过程、拆成多段的办公室消息）保持关闭。
   */
  markInterruptedTools?: boolean;
  /** 所在对话；只有对话页传，插件暂停结果才挂「继续」卡片。 */
  threadId?: string | null;
}

function hasRenderablePart(parts: RenderPart[]): boolean {
  return parts.some((part) => {
    if (part.type === "thinking" || part.type === "output") {
      return part.content.trim().length > 0;
    }
    if (part.type === "tool_call") {
      // todo_write 由独立 TodoListCard 承载；其专属事件尚未到达前仍应保留状态提示。
      return part.toolCalls.some((call) => call.toolName !== "todo_write");
    }
    return true;
  });
}

/** 末段自带进行中 / 待用户操作的展示（工具在跑、审批、提问、压缩、子代理），不再叠等待提示。 */
function isPartBusy(part: RenderPart | undefined): boolean {
  if (!part) return false;
  switch (part.type) {
    case "tool_call":
      return part.toolCalls.some(
        (call) => call.toolName !== "todo_write" && call.output === undefined && !call.failed,
      );
    case "tool_permission":
      return part.status === "pending";
    case "ask_question":
      return !part.answer && !part.answerExpired;
    case "compact_status":
      return part.status === "running";
    case "worker_group":
      return !part.workerGroup.allDone;
    default:
      return false;
  }
}

export function AssistantTurnBody({
  turn: sourceTurn,
  isStreaming = false,
  hidePinnedPlan = false,
  dockedTodoSeqNo = null,
  selectedModelKey = "",
  emptyStreamingFallback = null,
  foldProcess = true,
  markInterruptedTools = false,
  threadId = null,
  ...callbacks
}: AssistantTurnBodyProps) {
  const { t } = useTranslation("chat");
  // 登记的图片和本轮生图 / 截图是同一张时只显示一次；没有重复时是同一个对象。
  const turn = useMemo(() => dedupeArtifactImageTurn(sourceTurn), [sourceTurn]);
  // 这一轮是否在本组件里流式过：是则结束时的大折叠先展开再收起，并保持流式时的分组。
  const streamedRef = useRef<string | null>(null);
  if (isStreaming) streamedRef.current = turn.turnId;
  const finishedHere = streamedRef.current === turn.turnId && !isStreaming;

  // 只有轮次的最后一段才可能还在写：思考后跟了工具调用 / 卡片，思考就已结束，
  // 不能再按"最后一个非工具段"把它标成进行中。
  const lastPart = turn.parts[turn.parts.length - 1];
  const lastTextSeqNo =
    isStreaming &&
    lastPart &&
    (lastPart.type === "thinking" || lastPart.type === "output") &&
    lastPart.content.trim()
      ? lastPart.seqNo
      : null;
  const awaitingNextStep = isStreaming && lastTextSeqNo === null && !isPartBusy(lastPart);
  // 等待提示出现过就把位置留到轮次结束（没在等时只隐藏内容）：否则探索中新步骤收进折叠、
  // 不增高度时，提示每步收起又出现，贴底的对话就跟着一缩一长。
  const waitingSlotOpen = useHeldWhileStreaming(awaitingNextStep, isStreaming);
  const partWindow = usePartRenderWindow(turn.turnId, turn.parts.length, isStreaming);
  const reading = useDeferredTurnFold(turn.turnId, isStreaming, partWindow.rootRef);
  // 延后切换布局，不延后工具状态、结束标记或正文定稿。
  const keepLayout = isStreaming || reading;
  const seqNos = useMemo(() => turn.parts.map((part) => part.seqNo), [turn.parts]);
  const enterAfterSeqNo = usePartEnterBaseline(seqNos, isStreaming);
  const segments = useMemo(
    () => (foldProcess && !keepLayout ? buildTurnSegments(turn.parts) : null),
    [foldProcess, keepLayout, turn.parts],
  );
  const folded = segments !== null && hasFoldSegment(segments);
  // 查找命中 part 窗口裁掉的正文：先把前面的 part 放回来。
  useOnFindHit(partSegmentIds(turn.parts.slice(0, partWindow.start)), partWindow.showAll);
  const renderParts = useMemo(() => {
    let start = partWindow.start;
    while (
      start > 0 &&
      isExplorationScanPart(turn.parts[start]) &&
      isExplorationScanPart(turn.parts[start - 1])
    ) {
      start -= 1;
    }
    return turn.parts.slice(start);
  }, [partWindow.start, turn.parts]);

  if (!hasRenderablePart(turn.parts)) {
    return isStreaming ? <>{emptyStreamingFallback}</> : null;
  }

  const ctx: AssistantPartContext = {
    ...callbacks,
    turnId: turn.turnId,
    threadId,
    t,
    isStreaming,
    turnEnded: markInterruptedTools && !isStreaming,
    lastPartSeqNo: lastPart?.seqNo,
    lastTextSeqNo,
    hidePinnedPlan,
    dockedTodoSeqNo,
    selectedModelKey,
    absorbNarration: !isStreaming && !finishedHere,
    enterAfterSeqNo,
  };
  const nodes =
    folded && segments
      ? segments.flatMap((segment) =>
          segment.kind === "parts"
            ? renderAssistantParts(segment.parts, ctx)
            : [
                <TurnProcessFold
                  key={`fold-${segment.parts[0].seqNo}`}
                  toolCount={segment.toolCount}
                  thinkingCount={segment.thinkingCount}
                  collapseOnMount={finishedHere && !partWindow.hasEarlier}
                  findSegmentIds={partSegmentIds(segment.parts)}
                  renderBody={() => renderAssistantParts(segment.parts, ctx)}
                />,
              ],
        )
      : renderAssistantParts(renderParts, ctx);
  const showEarlier = partWindow.hasEarlier && !folded;

  return (
    <TurnStreamingContext.Provider value={keepLayout}>
      <div ref={partWindow.rootRef} className="space-y-2">
        {showEarlier && (
          <button
            ref={partWindow.sentinelRef}
            type="button"
            onClick={partWindow.loadEarlier}
            className="text-caption text-fg-muted hover:text-fg-secondary rounded-md px-3 py-1 transition-colors"
          >
            {t("message.loadEarlier")}
          </button>
        )}
        {nodes}
        {/* 等待提示第一次出现走高度过渡；之后在流式中只切可见性、不再开合（见 waitingSlotOpen），
            轮次结束才收起。段间距放进过渡内部，收起结束时不会再弹一下。 */}
        {emptyStreamingFallback !== null && (
          <div className="!mt-0">
            <Collapse open={waitingSlotOpen}>
              <div className={awaitingNextStep ? "pt-2" : "invisible pt-2"}>
                {emptyStreamingFallback}
              </div>
            </Collapse>
          </div>
        )}
      </div>
    </TurnStreamingContext.Provider>
  );
}
