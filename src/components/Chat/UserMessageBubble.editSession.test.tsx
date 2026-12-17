import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../i18n";
import type { RenderTurn } from "../../entities/chat/types";

const store = vi.hoisted(() => ({
  answered: { inMemory: false, afterHydration: false },
  hasVisibleAiOutput: vi.fn(),
  ensureThreadHydrated: vi.fn(),
  withdrawTurn: vi.fn(),
  branchAndResend: vi.fn(),
  segments: [] as Array<Record<string, unknown>>,
  /** 全量载入后才出现在内存里的片段（模拟按页渲染、这一轮不在尾页）。 */
  hydratedSegments: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../stores/chatStore", () => {
  const snapshot = () => ({
    modeByThread: {},
    threads: [],
    activeThreadId: "t1",
    hasVisibleAiOutput: store.hasVisibleAiOutput,
    ensureThreadHydrated: store.ensureThreadHydrated,
    withdrawTurn: store.withdrawTurn,
    branchAndResend: store.branchAndResend,
    stopStreaming: vi.fn(),
    setThreadMode: vi.fn(),
    contextUsageByThread: {},
    streamingByThread: {},
    segmentsByThread: { t1: store.segments },
    hydratedRevisionByThread: {},
    renderPagesByThread: {},
  });
  const useChatStore = (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = snapshot();
    return selector ? selector(state) : state;
  };
  useChatStore.getState = snapshot;
  return { useChatStore };
});

vi.mock("../../stores/modelStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/modelStore")>()),
  useModelStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedModelKey: "",
      modelByThread: {},
      effortByModel: {},
      enableThinking: true,
      thinkingByThread: {},
      setThreadThinking: vi.fn(),
      models: [],
    }),
}));

vi.mock("./ChatInputHeaderBar", () => ({ ChatInputHeaderBar: () => null }));
vi.mock("./ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("../../platform/dialog", () => ({ pickFilePaths: vi.fn(), pickDirectoryPaths: vi.fn() }));

import { UserMessageBubble } from "./UserMessageBubble";
import { useTurnWithdrawalStore } from "../../stores/turnWithdrawalStore";

const THREAD_ID = "t1";
const USER_TEXT = "原来的问题";

function userSegment(metadata: Record<string, unknown> = {}): Record<string, unknown> {
  return { turnId: "u1", role: "user", seqNo: 1, content: USER_TEXT, metadata };
}

function userTurn(): RenderTurn {
  return {
    turnId: "u1",
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: USER_TEXT,
    parts: [],
    toolCalls: [],
  };
}

function renderBubble(onFillInput = vi.fn(), { streaming = false } = {}) {
  const view = render(
    <div>
      <aside data-testid="sidebar">侧栏</aside>
      <main>
        <UserMessageBubble
          turn={userTurn()}
          threadId={THREAD_ID}
          isThreadStreaming={streaming}
          onFillInput={onFillInput}
        />
      </main>
    </div>,
  );
  return { ...view, onFillInput };
}

async function clickBubble() {
  await act(async () => {
    fireEvent.click(screen.getByText(USER_TEXT));
  });
}

function editor(): HTMLElement | null {
  return document.querySelector("[contenteditable='true']");
}

function sendButton(): HTMLElement {
  return screen.getByRole("button", { name: "发送" });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  let hydrated = false;
  store.answered = { inMemory: false, afterHydration: false };
  store.hasVisibleAiOutput.mockImplementation(
    (_turnId: string, _threadId: string, options?: { assumeAnsweredWhenMissing?: boolean }) => {
      if (hydrated) return store.answered.afterHydration;
      return store.answered.inMemory || (options?.assumeAnsweredWhenMissing ?? true);
    },
  );
  store.ensureThreadHydrated.mockImplementation(async () => {
    hydrated = true;
    store.segments = [...store.segments, ...store.hydratedSegments];
  });
  store.withdrawTurn.mockResolvedValue(USER_TEXT);
  store.branchAndResend.mockResolvedValue(undefined);
  store.segments = [];
  store.hydratedSegments = [];
});

afterEach(() => {
  vi.clearAllMocks();
  useTurnWithdrawalStore.setState({ pendingByThread: {} });
});

describe("点击已发送气泡", () => {
  it("内存里已能看到回答：直接进编辑态，不等全量载入", async () => {
    store.answered.inMemory = true;
    renderBubble();
    await clickBubble();

    expect(store.ensureThreadHydrated).not.toHaveBeenCalled();
    expect(store.withdrawTurn).not.toHaveBeenCalled();
    expect(editor()).not.toBeNull();
  });

  it("内存里找不到这一轮：全量载入后确认无回答，撤回并回填", async () => {
    store.hydratedSegments = [userSegment()];
    const { onFillInput } = renderBubble();
    await clickBubble();

    expect(store.ensureThreadHydrated).toHaveBeenCalledWith(THREAD_ID);
    expect(store.withdrawTurn).toHaveBeenCalledWith("u1", THREAD_ID);
    expect(onFillInput).toHaveBeenCalledWith(USER_TEXT, { skills: [], mentions: [] });
    expect(editor()).toBeNull();
  });

  it("撤回前取出发送时记下的技能 / 提及名，随原文一起交给输入框", async () => {
    store.segments = [userSegment({ explicitSkills: ["pdf"], mentionUsers: ["alice"] })];
    store.withdrawTurn.mockImplementation(async () => {
      store.segments = [];
      return USER_TEXT;
    });
    const { onFillInput } = renderBubble();
    await clickBubble();

    expect(onFillInput).toHaveBeenCalledWith(USER_TEXT, {
      skills: ["pdf"],
      mentions: ["alice"],
    });
  });

  it("载入期间气泡标记 busy，重复点击不会再触发一次", async () => {
    let finish: () => void = () => {};
    store.ensureThreadHydrated.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { container } = renderBubble();
    await clickBubble();
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    await clickBubble();
    expect(store.ensureThreadHydrated).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
  });

  it("载入失败：不撤回，进编辑态", async () => {
    store.ensureThreadHydrated.mockRejectedValue(new Error("THREAD_HYDRATION_INCOMPLETE"));
    renderBubble();
    await clickBubble();

    expect(store.withdrawTurn).not.toHaveBeenCalled();
    expect(editor()).not.toBeNull();
  });

  it("载入后仍找不到原文时不回填，避免清掉草稿", async () => {
    store.withdrawTurn.mockResolvedValue("");
    const { onFillInput } = renderBubble();
    await clickBubble();

    expect(store.withdrawTurn).toHaveBeenCalled();
    expect(onFillInput).not.toHaveBeenCalled();
  });
});

describe("流式回复中点击已发送气泡", () => {
  it("这一轮还没有可见回答：撤回并取消本轮，原文回到输入框", async () => {
    store.segments = [userSegment()];
    const { onFillInput } = renderBubble(vi.fn(), { streaming: true });
    await clickBubble();

    expect(store.withdrawTurn).toHaveBeenCalledWith("u1", THREAD_ID);
    expect(onFillInput).toHaveBeenCalledWith(USER_TEXT, { skills: [], mentions: [] });
    expect(editor()).toBeNull();
  });

  it("刚发送的一轮在内存里：不等载入与撤回，点击当下就回填", () => {
    store.segments = [userSegment({ explicitSkills: ["pdf"] })];
    store.withdrawTurn.mockReturnValue(new Promise<string>(() => {}));
    const { onFillInput } = renderBubble(vi.fn(), { streaming: true });
    act(() => {
      fireEvent.click(screen.getByText(USER_TEXT));
    });

    expect(store.ensureThreadHydrated).not.toHaveBeenCalled();
    expect(onFillInput).toHaveBeenCalledWith(USER_TEXT, { skills: ["pdf"], mentions: [] });
    expect(store.withdrawTurn).toHaveBeenCalledTimes(1);
  });

  it("撤回在途时再次点击：不重复撤回、不重复回填、不进编辑态", async () => {
    store.segments = [userSegment()];
    const { onFillInput } = renderBubble(vi.fn(), { streaming: true });
    await clickBubble();
    useTurnWithdrawalStore.setState({
      pendingByThread: { [THREAD_ID]: { turnId: "u1", cutSeqNo: 1 } },
    });
    await clickBubble();

    expect(store.withdrawTurn).toHaveBeenCalledTimes(1);
    expect(onFillInput).toHaveBeenCalledTimes(1);
    expect(editor()).toBeNull();
  });

  it("后台撤回失败：不抛未处理异常，也不进编辑态（恢复与提示由 store 负责）", async () => {
    store.segments = [userSegment()];
    store.withdrawTurn.mockRejectedValue(new Error("Host 未确认流已停止"));
    renderBubble(vi.fn(), { streaming: true });
    await clickBubble();

    expect(store.withdrawTurn).toHaveBeenCalledTimes(1);
    expect(editor()).toBeNull();
  });

  it("这一轮已有可见回答：照旧进编辑态，不撤回、不取消", async () => {
    store.answered.inMemory = true;
    const { onFillInput } = renderBubble(vi.fn(), { streaming: true });
    await clickBubble();

    expect(store.withdrawTurn).not.toHaveBeenCalled();
    expect(onFillInput).not.toHaveBeenCalled();
    expect(editor()).not.toBeNull();
  });
});

describe("编辑态提交", () => {
  beforeEach(() => {
    store.answered.inMemory = true;
  });

  it("提交在途时重复 Enter / 点发送只重发一次", async () => {
    let finish: () => void = () => {};
    store.branchAndResend.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderBubble();
    await clickBubble();
    const box = editor()!;
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(sendButton()).toBeDisabled();
    await act(async () => {
      fireEvent.click(sendButton());
    });
    expect(store.branchAndResend).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(editor()).toBeNull();
  });

  it("重发失败时保留编辑框供重试，且不抛出未处理异常", async () => {
    store.branchAndResend.mockRejectedValueOnce(new Error("SCOPE_STALE"));
    renderBubble();
    await clickBubble();
    await act(async () => {
      fireEvent.keyDown(editor()!, { key: "Enter" });
    });

    expect(editor()).not.toBeNull();
    expect(sendButton()).not.toBeDisabled();
    await act(async () => {
      fireEvent.keyDown(editor()!, { key: "Enter" });
    });
    expect(store.branchAndResend).toHaveBeenCalledTimes(2);
    expect(editor()).toBeNull();
  });
});

describe("退出编辑态", () => {
  beforeEach(() => {
    store.answered.inMemory = true;
  });

  it("点在 <main> 之外（侧栏）也退出", async () => {
    renderBubble();
    await clickBubble();
    fireEvent.mouseDown(screen.getByTestId("sidebar"));
    expect(editor()).toBeNull();
  });

  it("点在 portal 出去的 antd 浮层里不退出", async () => {
    renderBubble();
    await clickBubble();
    const overlay = document.createElement("div");
    overlay.className = "ant-popover";
    const inner = document.createElement("button");
    overlay.appendChild(inner);
    document.body.appendChild(overlay);
    fireEvent.mouseDown(inner);
    expect(editor()).not.toBeNull();
    overlay.remove();
  });

  it("焦点不在编辑框时按 Esc 也退出；已被浮层消费的 Esc 不退出", async () => {
    renderBubble();
    await clickBubble();
    const consumed = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    consumed.preventDefault();
    act(() => {
      window.dispatchEvent(consumed);
    });
    expect(editor()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(editor()).toBeNull();
  });

  it("窗口失焦不退出", async () => {
    renderBubble();
    await clickBubble();
    fireEvent.blur(window);
    expect(editor()).not.toBeNull();
  });
});
