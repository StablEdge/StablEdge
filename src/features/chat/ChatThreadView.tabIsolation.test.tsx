// @vitest-environment jsdom
/**
 * 标签隔离回归：
 * - 非活动标签的消息列表与 composer DOM（草稿文本 / chip）都保持挂载（根 display:none），
 *   切换不卸载重建，切回后原样可见；
 * - 每个标签的 composer 只按自己的 thread 解析模型 / 思考开关，别的标签切换不串台。
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const chatState = {
  modeByThread: {},
  activeThreadId: "thread-a",
  openTabIds: ["thread-a", "thread-b"],
  segmentsByThread: {},
  fileOutputsByThread: {},
  streamingByThread: {},
  errorNoticeByThread: {},
  sendMessage: vi.fn(),
  executePlan: vi.fn(),
  stopStreaming: vi.fn(),
  abandonHarness: vi.fn(),
  dismissErrorNotice: vi.fn(),
  setThreadMode: vi.fn(),
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../assets/Insufficient_balance.svg", () => ({ default: "icon.svg" }));
vi.mock("../../stores/chatStore", () => ({
  buildRenderTurns: () => [],
  buildRenderTurnsIncremental: () => [],
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) => selector(chatState),
}));
vi.mock("../../stores/historyWindow", () => ({
  groupTurnsIntoRounds: (turns: Array<{ turnId: string }>) =>
    turns.map((turn) => ({ id: turn.turnId, turns: [turn] })),
  roundsNeededForSegment: () => null,
  splitLatestRound: (turns: unknown[]) => ({ head: turns, userTurn: null, restTurns: [] }),
  takeRecentRounds: (turns: unknown[]) => turns,
  RENDER_INITIAL_ROUNDS: 10,
  RENDER_ROUNDS_BATCH: 10,
}));
vi.mock("../conversation-find/conversationFindStore", () => ({
  useConversationFindStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ revealByThread: {}, byThread: {} }),
}));
vi.mock("../../stores/enterpriseEntitlementStore", () => ({
  useEnterpriseEntitlementStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      canUseAgent: true,
      canStartInference: true,
      accountingPending: false,
      lastErrorCode: null,
    }),
}));
vi.mock("../../entities/quota/desktopEntitlement", () => ({
  inferenceBlockReason: () => null,
}));
vi.mock("../quota-extension", () => ({
  BudgetExtensionEntry: () => null,
  QuotaRefreshButton: () => null,
}));
vi.mock("../../components/Chat/ChatMessageList", () => ({
  ChatMessageList: ({ threadId }: { threadId: string | null }) => (
    <div data-testid="message-list" data-thread={threadId ?? "draft"} />
  ),
}));
vi.mock("../../components/Chat/ChatMessageListBoundary", () => ({
  ChatMessageListBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../../components/Chat/ChatErrorNotice", () => ({ ChatErrorNotice: () => null }));
vi.mock("../../components/Chat/chatCards", () => ({ HarnessInterruptedCard: () => null }));
// 空对话示例卡读多个真实 store（对话列表、待办、产物），和本组的分栏隔离无关，挡掉。
vi.mock("./example-prompts/ChatExamplePrompts", () => ({ ChatExamplePrompts: () => null }));
vi.mock("../../shared/ui/PreviewConfirmDialog", () => ({ PreviewConfirmDialog: () => null }));
vi.mock("../../shared/ui/InlineAlert", () => ({ InlineAlert: () => null }));
vi.mock("../../stores/planHelpers", () => ({ findInterruptedHarnessPlan: () => null }));
// 部分替换：QueuedMessages → UserMessageContent 还要用到 SKILL_TOKEN_PREFIX 等真实导出。
vi.mock("../../components/Chat/chatInput", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../components/Chat/chatInput")>()),
  serializeEditable: (el: HTMLElement) => el.textContent ?? "",
}));
vi.mock("../../components/Chat/useChatScroll", () => ({
  useChatScroll: () => ({
    scrollContainerRef: { current: null },
    contentWrapRef: { current: null },
    messagesEndRef: { current: null },
    showScrollBtn: false,
    resumeAutoScroll: vi.fn(),
  }),
}));
vi.mock("../../components/Chat/useChatAutocomplete", () => ({
  useChatAutocomplete: () => ({}),
}));
const attachmentsActiveByThread = vi.hoisted(() => new Map<string, boolean>());
vi.mock("../../components/Chat/useChatAttachments", () => ({
  useChatAttachments: ({ threadId, active }: { threadId: string | null; active?: boolean }) => {
    attachmentsActiveByThread.set(threadId ?? "draft", active ?? true);
    return {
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
    };
  },
}));
const composerHandlerInputs = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock("../../components/Chat/useComposerHandlers", () => ({
  useComposerHandlers: (options: Record<string, unknown>) => {
    composerHandlerInputs.set(String(options.threadId ?? "draft"), options);
    return { handleSend: vi.fn(), handleInput: vi.fn(), handleKeyDown: vi.fn() };
  },
}));
vi.mock("../../components/Chat/ChatComposer", () => ({
  ChatComposer: ({
    threadId,
    editableRef,
    enableThinking,
    setEnableThinking,
  }: {
    threadId: string | null;
    editableRef: React.RefObject<HTMLDivElement | null>;
    enableThinking: boolean;
    setEnableThinking: (enabled: boolean) => void;
  }) => (
    <div data-testid={`composer-${threadId ?? "draft"}`} data-thinking={String(enableThinking)}>
      <div ref={editableRef} contentEditable data-testid={`editable-${threadId ?? "draft"}`} />
      <button type="button" onClick={() => setEnableThinking(!enableThinking)}>
        toggle-{threadId}
      </button>
    </div>
  ),
}));
vi.mock("../../api/client", () => ({ apiClient: { getAgent: vi.fn() } }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import { useModelStore } from "../../stores/modelStore";
import { ChatThreadView } from "./ChatThreadView";

function Harness({ activeId }: { activeId: string }) {
  return (
    <>
      <ChatThreadView threadId="thread-a" active={activeId === "thread-a"} compact={false} />
      <ChatThreadView threadId="thread-b" active={activeId === "thread-b"} compact={false} />
    </>
  );
}

describe("ChatThreadView tab isolation", () => {
  beforeEach(() => {
    attachmentsActiveByThread.clear();
    composerHandlerInputs.clear();
    useModelStore.setState({
      models: [
        { key: "claude", label: "Claude", displayName: "Claude" },
        { key: "qwen", label: "Qwen", displayName: "Qwen" },
      ],
      selectedModelKey: "claude",
      enableThinking: true,
      modelByThread: {},
      thinkingByThread: {},
      effortByModel: {},
      catalogStatus: "ready",
    });
  });

  it("keeps the inactive composer mounted so the draft survives a tab switch", () => {
    const { rerender } = render(<Harness activeId="thread-a" />);

    // 两个标签的消息列表与 composer 都在 DOM 里；只有活动标签的根可见。
    expect(
      screen.getAllByTestId("message-list").map((el) => el.getAttribute("data-thread")),
    ).toEqual(["thread-a", "thread-b"]);
    expect(screen.getByTestId("composer-thread-a")).toBeInTheDocument();
    expect(screen.getByTestId("composer-thread-b")).toBeInTheDocument();
    const activeRoots = () =>
      [...document.querySelectorAll("[data-thread-view-active='true']")].map((root) =>
        root.querySelector("[data-testid='message-list']")?.getAttribute("data-thread"),
      );
    expect(activeRoots()).toEqual(["thread-a"]);

    const editableA = screen.getByTestId("editable-thread-a");
    editableA.textContent = "draft in A";

    rerender(<Harness activeId="thread-b" />);
    expect(activeRoots()).toEqual(["thread-b"]);
    // 切走的列表 DOM 原样保留，不卸载重建。
    expect(screen.getAllByTestId("message-list")).toHaveLength(2);

    rerender(<Harness activeId="thread-a" />);
    expect(screen.getByTestId("editable-thread-a").textContent).toBe("draft in A");
    expect(screen.getByTestId("editable-thread-b").textContent).toBe("");
  });

  it("only the active thread registers attachment drop listeners", () => {
    const { rerender } = render(<Harness activeId="thread-a" />);
    expect(attachmentsActiveByThread.get("thread-a")).toBe(true);
    expect(attachmentsActiveByThread.get("thread-b")).toBe(false);

    rerender(<Harness activeId="thread-b" />);
    expect(attachmentsActiveByThread.get("thread-a")).toBe(false);
    expect(attachmentsActiveByThread.get("thread-b")).toBe(true);
  });

  it("resolves model and thinking per thread for display and send payload", () => {
    render(<Harness activeId="thread-a" />);

    // 进入视图后两条对话都被钉在当时的默认值上。
    expect(useModelStore.getState().modelByThread).toEqual({
      "thread-a": "claude",
      "thread-b": "claude",
    });

    act(() => {
      useModelStore.getState().setThreadModel("thread-a", "qwen");
    });
    expect(composerHandlerInputs.get("thread-a")?.selectedModelKey).toBe("qwen");
    expect(composerHandlerInputs.get("thread-b")?.selectedModelKey).toBe("claude");

    act(() => {
      screen.getByText("toggle-thread-a").click();
    });
    expect(screen.getByTestId("composer-thread-a").getAttribute("data-thinking")).toBe("false");
    expect(screen.getByTestId("composer-thread-b").getAttribute("data-thinking")).toBe("true");
    expect(composerHandlerInputs.get("thread-a")?.enableThinking).toBe(false);
    expect(composerHandlerInputs.get("thread-b")?.enableThinking).toBe(true);
  });
});
