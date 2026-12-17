/**
 * Task Builder 对话面板：标签栏对齐对话工作区（历史 / 新建 / 关闭标签），
 * 消息与输入走 `BuilderChatWorkspace`（`ChatComposer` + 用户气泡）。
 *
 * 两种摆法：
 * - 停靠：画布右侧一栏，左缘分隔条改宽度；
 * - 浮动：`FloatingWindowShell` 常驻浮窗，portal 到 body、视口坐标、按视口夹紧，
 *   不再被画布容器的 overflow 裁掉；位置 / 尺寸松手后写回 store 持久化，
 *   并避让内嵌浏览器（`useBuilderBrowserAvoidance`）。
 *
 * 浮窗挂到 body 后读不到工作区面板对 `--surface` 的覆盖，外壳只用 `bg-surface-overlay`；
 * `shadow-chat-pop` 深色自带 1px 边，外壳不再加 `border`。
 */
import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PanelSplitter } from "../../../../components/Layout/projectFiles/PanelSplitter";
import type { ApprovalScope, ChatSegment } from "../../../../entities/chat/types";
import {
  FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR,
  FloatingWindowShell,
} from "../../../../shared/ui/overlay";
import type { TabReorderPlacement } from "../../../../shared/ui/WorkspaceTabBar";
import { TASK_BUILDER_PANEL } from "../../constants";
import {
  TASK_BUILDER_FLOATING_INSETS,
  TASK_BUILDER_FLOATING_MIN_SIZE,
} from "../../builder/taskBuilderFloating";
import type { TaskBuilderConversation } from "../../builder/taskBuilderStore";
import type {
  TaskBuilderApproval,
  TaskBuilderPanelMode,
  TaskBuilderQuestion,
  TaskBuilderShellPolicy,
} from "../../builder/taskBuilderTypes";
import { BuilderChatWorkspace } from "./BuilderChatWorkspace";
import { BuilderPanelHeader } from "./BuilderPanelHeader";
import { useBuilderBrowserAvoidance } from "./useBuilderBrowserAvoidance";

/** 拖拽区里的标签本身可拖动排序，不能被当成拖窗口。 */
const BUILDER_DRAG_EXCLUDE_SELECTOR = `${FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR},[data-workspace-tab-id]`;
const FLOATING_PANEL_CLASS =
  "flex flex-col overflow-hidden rounded-chat-block bg-surface-overlay shadow-chat-pop";
const BROWSER_PAUSED_NOTE_CLASS =
  "shrink-0 border-b border-line bg-chat-block px-3 py-1.5 text-caption text-fg-muted";
const DOCKED_PANEL_CLASS = "flex h-full shrink-0 flex-col border-l border-line bg-surface";

interface BuilderPanelProps {
  mode: TaskBuilderPanelMode;
  /** 浮动模式的视口坐标；`null` = 还没摆过，按视口右上取默认位。 */
  position: { x: number; y: number } | null;
  size: { width: number; height: number };
  dockedWidth: number;
  conversations: TaskBuilderConversation[];
  openConversations: TaskBuilderConversation[];
  activeThreadId: string | null;
  segments: ChatSegment[];
  busy: boolean;
  streaming: boolean;
  streamingConversationId: string | null;
  streamingTurnId: string | null;
  error: string | null;
  question: TaskBuilderQuestion | null;
  approval: TaskBuilderApproval | null;
  shellPolicy: TaskBuilderShellPolicy;
  modelKey: string;
  effortByModel: Record<string, string>;
  enableThinking: boolean;
  onModeChange: (mode: TaskBuilderPanelMode) => void;
  onPositionChange: (position: { x: number; y: number }) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  onDockedWidthChange: (width: number) => void;
  onCreateConversation: () => void;
  onSwitchConversation: (threadId: string) => void;
  onCloseConversation: (threadId: string) => void;
  onReorderConversation: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  onSend: (prompt: string) => void;
  onAbort: () => void;
  onAnswer: (answer: string) => void;
  onApprove: (approved: boolean, scope?: ApprovalScope) => void;
  onShellPolicyChange: (policy: TaskBuilderShellPolicy) => void;
  onModelChange: (modelKey: string) => void;
  onModelEffortChange: (modelKey: string, effort: string) => void;
  onThinkingChange: (enabled: boolean) => void;
  onClose: () => void;
}

function startDockedResize(
  event: ReactPointerEvent,
  dockedWidth: number,
  onDockedWidthChange: (width: number) => void,
) {
  event.preventDefault();
  const startX = event.clientX;
  const move = (next: PointerEvent) => onDockedWidthChange(dockedWidth + startX - next.clientX);
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
}

type FloatingBuilderPanelProps = Pick<
  BuilderPanelProps,
  "position" | "size" | "onPositionChange" | "onSizeChange"
> & { header: ReactNode; children: ReactNode };

/** 浮动模式：原位留一个锚点找画布可见区，窗口本体 portal 到 body。 */
function FloatingBuilderPanel({
  position,
  size,
  onPositionChange,
  onSizeChange,
  header,
  children,
}: FloatingBuilderPanelProps) {
  const { t } = useTranslation("tasks");
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const avoid = useBuilderBrowserAvoidance(anchorRef, position, size, onPositionChange);
  return (
    <>
      <span ref={anchorRef} hidden aria-hidden />
      <FloatingWindowShell
        position={avoid.position}
        size={size}
        onPositionChange={onPositionChange}
        onSizeChange={onSizeChange}
        minSize={TASK_BUILDER_FLOATING_MIN_SIZE}
        viewportInset={TASK_BUILDER_FLOATING_INSETS}
        dragExcludeSelector={BUILDER_DRAG_EXCLUDE_SELECTOR}
        ariaLabel={t("builder.title")}
        className={FLOATING_PANEL_CLASS}
        style={avoid.style}
      >
        {header}
        {avoid.blocked ? (
          <p role="status" className={BROWSER_PAUSED_NOTE_CLASS}>
            {t("builder.browserPaused")}
          </p>
        ) : null}
        {children}
      </FloatingWindowShell>
    </>
  );
}

export function BuilderPanel(props: BuilderPanelProps) {
  const { mode, size, dockedWidth } = props;

  const header: ReactNode = (
    <BuilderPanelHeader
      mode={mode}
      conversations={props.conversations}
      openConversations={props.openConversations}
      activeThreadId={props.activeThreadId}
      streamingConversationId={props.streamingConversationId}
      onModeChange={props.onModeChange}
      onCreateConversation={props.onCreateConversation}
      onSwitchConversation={props.onSwitchConversation}
      onCloseConversation={props.onCloseConversation}
      onReorderConversation={props.onReorderConversation}
      onClose={props.onClose}
    />
  );
  const workspace: ReactNode = (
    <BuilderChatWorkspace
      threadId={props.activeThreadId}
      segments={props.segments}
      busy={props.busy}
      streaming={props.streaming}
      streamingTurnId={props.streamingTurnId}
      error={props.error}
      question={props.question}
      approval={props.approval}
      shellPolicy={props.shellPolicy}
      modelKey={props.modelKey}
      effortByModel={props.effortByModel}
      enableThinking={props.enableThinking}
      onSend={props.onSend}
      onAbort={props.onAbort}
      onAnswer={props.onAnswer}
      onApprove={props.onApprove}
      onShellPolicyChange={props.onShellPolicyChange}
      onModelChange={props.onModelChange}
      onModelEffortChange={props.onModelEffortChange}
      onThinkingChange={props.onThinkingChange}
    />
  );

  if (mode === "floating") {
    return (
      <FloatingBuilderPanel
        position={props.position}
        size={size}
        onPositionChange={props.onPositionChange}
        onSizeChange={props.onSizeChange}
        header={header}
      >
        {workspace}
      </FloatingBuilderPanel>
    );
  }

  return (
    <>
      <PanelSplitter
        onResizeStart={(event) => startDockedResize(event, dockedWidth, props.onDockedWidthChange)}
      />
      <section
        style={{
          width: dockedWidth,
          minWidth: TASK_BUILDER_PANEL.minWidth,
          maxWidth: TASK_BUILDER_PANEL.maxWidth,
        }}
        className={DOCKED_PANEL_CLASS}
      >
        {header}
        {workspace}
      </section>
    </>
  );
}
