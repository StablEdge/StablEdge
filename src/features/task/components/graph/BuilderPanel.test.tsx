import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { FLOATING_WINDOW_DRAG_HANDLE_ATTR } from "../../../../shared/ui/overlay";
import { createSegment } from "../../../../stores/renderTurns";
import { TASK_BUILDER_FLOATING } from "../../constants";
import { BuilderPanel } from "./BuilderPanel";
import { BUILDER_FLOATING_HEADER_CLASS } from "./graphChromeConstants";

vi.mock("../../../../components/Chat/AssistantTurnBody", () => ({
  AssistantTurnBody: ({ turn }: { turn: { finalText?: string } }) => (
    <div data-testid="assistant-markdown">{turn.finalText}</div>
  ),
}));
vi.mock("../../../../components/Chat/ModelSelector", () => ({
  ModelCascader: ({ selectedKey }: { selectedKey: string }) => (
    <button>{selectedKey || "请选择模型"}</button>
  ),
}));
vi.mock("../../../../components/Chat/chatCards/AskQuestionCard", () => ({
  AskQuestionCard: ({ question }: { question: string }) => <div>{question}</div>,
}));
vi.mock("../../../../components/Chat/chatCards/ToolPermissionCard", () => ({
  ToolPermissionCard: ({ toolName }: { toolName: string }) => <div>approval:{toolName}</div>,
}));
vi.mock("../../../../components/Chat/ChatComposer", () => ({
  ChatComposer: ({
    leadingExtras,
    trailingExtras,
    enableThinking,
  }: {
    leadingExtras?: ReactNode;
    trailingExtras?: ReactNode;
    enableThinking: boolean;
  }) => (
    <div>
      {leadingExtras}
      <button type="button" aria-pressed={enableThinking} title="深度思考已开启：mock" />
      {trailingExtras}
    </div>
  ),
}));
vi.mock("../../../../components/Chat/useChatAttachments", () => ({
  useChatAttachments: () => ({
    attachedFiles: [],
    setAttachedFiles: vi.fn(),
    isCopyingFiles: false,
    setIsCopyingFiles: vi.fn(),
    isDragOver: false,
    handleFilePick: vi.fn(),
    handleFolderPick: vi.fn(),
    handlePaste: vi.fn(),
    handleDragOver: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));
vi.mock("../../../../components/Chat/useChatAutocomplete", () => ({
  useChatAutocomplete: () => ({
    filteredSkills: [],
    showSkillMenu: false,
    setShowSkillMenu: vi.fn(),
    skillMenuIdx: 0,
    setSkillMenuIdx: vi.fn(),
    skillMenuRef: { current: null },
    insertSkill: vi.fn(),
    filteredColleagues: [],
    showMentionMenu: false,
    setShowMentionMenu: vi.fn(),
    mentionMenuIdx: 0,
    setMentionMenuIdx: vi.fn(),
    mentionMenuRef: { current: null },
    insertMention: vi.fn(),
    checkTriggers: vi.fn(),
  }),
}));
vi.mock("../../../../components/Chat/useComposerHandlers", () => ({
  useComposerHandlers: () => ({
    handleSend: vi.fn(),
    handleInput: vi.fn(),
    handleKeyDown: vi.fn(),
  }),
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("BuilderPanel", () => {
  it("复用 Markdown、问答、审批与独立模型控件", () => {
    const threadId = "taskbuilder-task-1";
    render(
      <BuilderPanel
        mode="docked"
        position={{ x: 0, y: 0 }}
        size={{ width: 420, height: 560 }}
        dockedWidth={420}
        conversations={[
          {
            id: threadId,
            title: "新对话 1",
            createdAt: 1,
            updatedAt: 1,
          },
        ]}
        openConversations={[
          {
            id: threadId,
            title: "新对话 1",
            createdAt: 1,
            updatedAt: 1,
          },
        ]}
        activeThreadId={threadId}
        segments={[
          createSegment(
            threadId,
            "turn-assistant-1",
            1,
            "assistant",
            "assistant_final",
            "**已完成**",
          ),
        ]}
        busy={false}
        streaming={false}
        streamingConversationId={null}
        streamingTurnId={null}
        error={null}
        question={{
          questionId: "q1",
          question: "请选择语言",
          options: [{ label: "中文" }],
          allowMultiple: false,
        }}
        approval={{
          approvalId: "a1",
          toolName: "shell_execute",
          toolInput: { action_name: "检查环境", command: "pwd" },
          approvalMode: "always",
        }}
        shellPolicy="always"
        modelKey=""
        effortByModel={{}}
        enableThinking
        onModeChange={vi.fn()}
        onPositionChange={vi.fn()}
        onSizeChange={vi.fn()}
        onDockedWidthChange={vi.fn()}
        onCreateConversation={vi.fn()}
        onSwitchConversation={vi.fn()}
        onCloseConversation={vi.fn()}
        onReorderConversation={vi.fn()}
        onSend={vi.fn()}
        onAbort={vi.fn()}
        onAnswer={vi.fn()}
        onApprove={vi.fn()}
        onShellPolicyChange={vi.fn()}
        onModelChange={vi.fn()}
        onModelEffortChange={vi.fn()}
        onThinkingChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "历史会话" })).toBeInTheDocument();
    expect(screen.getByTestId("assistant-markdown")).toHaveTextContent("**已完成**");
    expect(screen.getByText("请选择语言")).toBeInTheDocument();
    expect(screen.getByText("approval:shell_execute")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "请选择模型" })).toBeInTheDocument();
    // 思考开关没有 aria-label，可及名称取自 tooltip（"深度思考已开启：…"），所以按
    // 前缀匹配而不是全等——tooltip 后半句的措辞调整不该让本测试假失败。
    expect(screen.getByRole("button", { name: /^深度思考已开启/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTitle("Shell 执行确认")).toHaveValue("always");
  });
});

type PanelProps = ComponentProps<typeof BuilderPanel>;

const FLOAT_SIZE = { width: 420, height: 560 };
const originalViewport = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function floatingProps(overrides: Partial<PanelProps> = {}): PanelProps {
  return {
    mode: "floating",
    position: null,
    size: FLOAT_SIZE,
    dockedWidth: 420,
    conversations: [],
    openConversations: [],
    activeThreadId: null,
    segments: [],
    busy: false,
    streaming: false,
    streamingConversationId: null,
    streamingTurnId: null,
    error: null,
    question: null,
    approval: null,
    shellPolicy: "always",
    modelKey: "",
    effortByModel: {},
    enableThinking: false,
    onModeChange: vi.fn(),
    onPositionChange: vi.fn(),
    onSizeChange: vi.fn(),
    onDockedWidthChange: vi.fn(),
    onCreateConversation: vi.fn(),
    onSwitchConversation: vi.fn(),
    onCloseConversation: vi.fn(),
    onReorderConversation: vi.fn(),
    onSend: vi.fn(),
    onAbort: vi.fn(),
    onAnswer: vi.fn(),
    onApprove: vi.fn(),
    onShellPolicyChange: vi.fn(),
    onModelChange: vi.fn(),
    onModelEffortChange: vi.fn(),
    onThinkingChange: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function floatingWindow(): HTMLElement {
  return screen.getByRole("dialog", { name: "任务搭建 Agent" });
}

function rectOf(element: HTMLElement) {
  const left = Number.parseFloat(element.style.left);
  const top = Number.parseFloat(element.style.top);
  const width = Number.parseFloat(element.style.width);
  const height = Number.parseFloat(element.style.height);
  return { left, top, right: left + width, bottom: top + height };
}

describe("BuilderPanel 浮动模式", () => {
  afterEach(() => setViewport(originalViewport.width, originalViewport.height));

  it("portal 到 body、fixed 定位，不在画布容器里被裁掉", () => {
    setViewport(1440, 900);
    render(
      <div data-testid="canvas" style={{ overflow: "hidden" }}>
        <BuilderPanel {...floatingProps()} />
      </div>,
    );
    const panel = floatingWindow();
    expect(screen.getByTestId("canvas")).not.toContainElement(panel);
    expect(panel.style.position).toBe("fixed");
    expect(panel).toHaveClass("rounded-chat-block", "bg-surface-overlay", "shadow-chat-pop");
    // 挂到 body 后 bg-surface 读不到工作区覆盖会发黑；阴影自带边，不再叠 border。
    expect(panel).not.toHaveClass("bg-surface");
    expect(panel).not.toHaveClass("border");
  });

  it("没摆过时默认放在视口右上、标题栏下方", () => {
    setViewport(1440, 900);
    render(<BuilderPanel {...floatingProps()} />);
    const rect = rectOf(floatingWindow());
    expect(rect.right).toBe(1440 - TASK_BUILDER_FLOATING.edgeMargin);
    expect(rect.top).toBe(TASK_BUILDER_FLOATING.titlebarInset + TASK_BUILDER_FLOATING.edgeMargin);
  });

  it("保存的位置超出视口时夹紧显示，不进标题栏", () => {
    setViewport(1024, 700);
    render(<BuilderPanel {...floatingProps({ position: { x: 3000, y: 0 } })} />);
    const rect = rectOf(floatingWindow());
    expect(rect.right).toBe(1024);
    expect(rect.top).toBe(TASK_BUILDER_FLOATING.titlebarInset);
  });

  it("右侧栏出现 / 窗口变窄后，浮窗仍完整可见", () => {
    setViewport(1440, 900);
    const view = render(
      <div style={{ display: "flex" }}>
        <div data-testid="canvas">
          <BuilderPanel {...floatingProps({ position: { x: 1000, y: 300 } })} />
        </div>
      </div>,
    );
    view.rerender(
      <div style={{ display: "flex" }}>
        <div data-testid="canvas">
          <BuilderPanel {...floatingProps({ position: { x: 1000, y: 300 } })} />
        </div>
        <aside style={{ width: 360 }}>side</aside>
      </div>,
    );
    setViewport(1100, 700);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    const rect = rectOf(floatingWindow());
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(TASK_BUILDER_FLOATING.titlebarInset);
    expect(rect.right).toBeLessThanOrEqual(1100);
    expect(rect.bottom).toBeLessThanOrEqual(700);
  });

  it("拖标签栏移动窗口，松手后才提交位置；点按钮不触发拖动", () => {
    setViewport(1440, 900);
    const onPositionChange = vi.fn();
    render(<BuilderPanel {...floatingProps({ position: { x: 200, y: 100 }, onPositionChange })} />);
    const handle = floatingWindow().querySelector(`[${FLOATING_WINDOW_DRAG_HANDLE_ATTR}]`);
    expect(handle).not.toBeNull();

    fireEvent.pointerDown(screen.getByRole("button", { name: "历史会话" }), {
      button: 0,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 60 });
    fireEvent.pointerUp(window, { clientX: 60, clientY: 60 });
    expect(onPositionChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(handle as Element, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 40 });
    expect(onPositionChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 60, clientY: 40 });
    expect(onPositionChange).toHaveBeenCalledWith({ x: 250, y: 130 });
  });

  it("停靠模式不带拖拽区，仍是画布右侧一栏", () => {
    render(<BuilderPanel {...floatingProps({ mode: "docked" })} />);
    expect(screen.queryByRole("dialog", { name: "任务搭建 Agent" })).toBeNull();
    expect(document.querySelector(`[${FLOATING_WINDOW_DRAG_HANDLE_ATTR}]`)).toBeNull();
    // 停靠时头部跟工作区走，不改 pane 变量。
    expect(document.querySelector("[class*='--workspace-pane-chrome']")).toBeNull();
  });

  it("浮窗头部把 pane 底色变量指到 chat-block：标签栏不再退回 --surface 画成黑带", () => {
    setViewport(1440, 900);
    render(<BuilderPanel {...floatingProps()} />);
    const handle = floatingWindow().querySelector<HTMLElement>(
      `[${FLOATING_WINDOW_DRAG_HANDLE_ATTR}]`,
    );
    expect(handle).not.toBeNull();
    expect(handle).toHaveClass(...BUILDER_FLOATING_HEADER_CLASS.split(" "));
    expect(BUILDER_FLOATING_HEADER_CLASS).toContain(
      "[--workspace-pane-chrome:var(--chat-block-bg)]",
    );
    // 画底色的是里面带 .workspace-pane-header 的标签栏，它必须在这层变量的作用范围里。
    const paneHeader = handle?.querySelector(".workspace-pane-header");
    expect(paneHeader).not.toBeNull();
  });
});
