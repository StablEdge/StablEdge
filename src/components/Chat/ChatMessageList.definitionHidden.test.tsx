// @vitest-environment jsdom
/**
 * 发给模型的全文（`metadata.modelContent`，含 definition head/foot）与工具结果末尾的
 * `&lt;definition-reminder>` 只供下一轮回放，聊天界面不能显示。这里走真实链路：
 * 流事件处理器写 metadata → `buildRenderTurns` → `ChatMessageList` 渲染，再检查 DOM。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatSegment, RenderTurn } from "../../entities/chat/types";
import type { ChatState } from "../../stores/chatState";
import { buildRenderTurns, createSegment } from "../../stores/renderTurns";
import {
  handleToolResultReminder,
  handleUserMessageDefinition,
} from "../../stores/streamHandlers/streamDefinition";
import type { StreamContext } from "../../stores/streamHandlers/streamSegments";

vi.mock("../../stores/chatStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatStore")>()),
  useChatStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      modeByThread: {},
      threads: [],
      activeThreadId: "t1",
      hasVisibleAiOutput: () => true,
      ensureThreadHydrated: async () => {},
      withdrawTurn: vi.fn(),
      branchAndResend: vi.fn(),
      stopStreaming: vi.fn(),
      setThreadMode: vi.fn(),
      submitToolApproval: vi.fn(),
      submitQuestionAnswer: vi.fn(),
      statusText: "",
      statusTextByThread: {} as Record<string, string>,
      contextUsageByThread: {},
      streamingByThread: {},
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock("../../stores/uiPreferencesStore", () => {
  const state = { values: {} as Record<string, string>, loaded: false };
  const useUiPreferences = (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(state) : state;
  useUiPreferences.subscribe = () => () => {};
  useUiPreferences.getState = () => state;
  return { useUiPreferences };
});

vi.mock("../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, {
    getState: () => ({}),
  }),
}));

import { ChatMessageList } from "./ChatMessageList";

const TID = "t1";
const TURN = "turn-assistant-1";

const USER_TEXT = "帮我看看这份文档";
const TOOL_OUTPUT = "文档第一页的正文";
const FINAL_TEXT = "文档讲的是季度计划";

/** 只出现在模型可见部分的标记；渲染结果里出现任何一个都算泄露。 */
const HEAD_MARKER = "HEAD_ONLY_cwd_marker";
const FOOT_MARKER = "FOOT_ONLY_marker";
const REMINDER_MARKER = "REMINDER_ONLY_skills_marker";
const MODEL_CONTENT = [
  "<definition-head>",
  `cwd: D:/work/${HEAD_MARKER}`,
  "</definition-head>",
  "<definition-body>",
  USER_TEXT,
  "</definition-body>",
  "<definition-foot>",
  FOOT_MARKER,
  "</definition-foot>",
].join("\n");
/** sidecar 追加的原样提醒块：真实的 `<` 开头标签（用字符码拼出）。 */
const LT = String.fromCharCode(60);
const REMINDER = [
  `${LT}definition-reminder>`,
  `<skills>${REMINDER_MARKER}</skills>`,
  `${LT}/definition-reminder>`,
].join("\n");
const DEFINITION_STATE = { v: 1, keys: { cwd: "sha256:a" } };
const MODEL_ONLY = [
  HEAD_MARKER,
  FOOT_MARKER,
  REMINDER_MARKER,
  "definition-head",
  "definition-body",
  "definition-foot",
  "definition-reminder",
  "sha256:a",
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** 一轮对话的段，经由真实的流事件处理器写入 modelContent 与 reminder。 */
function segmentsWithDefinition(): ChatSegment[] {
  const state = {
    segmentsByThread: {
      [TID]: [
        createSegment(TID, "turn-user-1", 1, "user", "user", USER_TEXT),
        createSegment(TID, TURN, 2, "assistant", "tool_call", '{"path":"a.docx"}', {
          toolCallId: "call-1",
          toolName: "office",
          modelIterationId: "iter-1",
        }),
        createSegment(TID, TURN, 3, "assistant", "tool_result", TOOL_OUTPUT, {
          toolCallId: "call-1",
          toolName: "office",
          modelIterationId: "iter-1",
        }),
        createSegment(TID, TURN, 4, "assistant", "assistant_final", FINAL_TEXT),
      ],
    },
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;

  handleUserMessageDefinition(
    { model_content: MODEL_CONTENT, definition_state: DEFINITION_STATE },
    ctx,
  );
  handleToolResultReminder(
    { call_id: "call-1", reminder: REMINDER, definition_state: DEFINITION_STATE },
    ctx,
  );
  return state.segmentsByThread[TID];
}

const noop = () => {};
const nullRef = { current: null };

function renderList(turns: RenderTurn[]): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ChatMessageList
        compact={false}
        turns={turns}
        isStreaming={false}
        currentStreamingTurnId={null}
        threadId={TID}
        hasMoreHistory={false}
        onLoadMoreHistory={noop}
        scrollContainerRef={nullRef}
        contentWrapRef={nullRef}
        messagesEndRef={nullRef}
        showScrollBtn={false}
        resumeAutoScroll={noop}
        onFillInput={noop}
        onQuoteMessage={noop}
        onExecutePlan={noop}
        onRevisePlan={noop}
      />,
    ),
  );
  return host;
}

/** DOM 文本加上所有属性值（title、aria-label、data-* 等），防止藏在属性里泄露。 */
function renderedSurface(container: HTMLElement): string {
  const attrs = [...container.querySelectorAll("*")].flatMap((el) =>
    [...el.attributes].map((attr) => attr.value),
  );
  return [container.textContent ?? "", ...attrs].join("\n");
}

describe("聊天界面不显示发给模型的 definition 内容", () => {
  it("前提：metadata 里确实存着 modelContent（含 head/foot）和 reminder", () => {
    const segments = segmentsWithDefinition();
    const user = segments.find((segment) => segment.segType === "user")!;
    const result = segments.find((segment) => segment.segType === "tool_result")!;

    expect(user.content).toBe(USER_TEXT);
    expect(user.metadata?.modelContent).toBe(MODEL_CONTENT);
    expect(user.metadata?.definitionState).toEqual(DEFINITION_STATE);
    expect(result.content).toBe(TOOL_OUTPUT);
    expect(result.metadata?.definitionReminder).toBe(REMINDER);
  });

  it("渲染数据只带用户可见正文与工具输出", () => {
    const turns = buildRenderTurns(segmentsWithDefinition());
    const serialized = JSON.stringify(turns);

    expect(turns.find((turn) => turn.role === "user")?.userText).toBe(USER_TEXT);
    const calls = turns.find((turn) => turn.role === "assistant")?.toolCalls ?? [];
    expect(calls.map((call) => call.output)).toEqual([TOOL_OUTPUT]);
    for (const marker of MODEL_ONLY) expect(serialized).not.toContain(marker);
  });

  it("渲染出的 DOM 显示用户正文和回答，不含 modelContent 与 reminder", () => {
    const container = renderList(buildRenderTurns(segmentsWithDefinition()));
    const surface = renderedSurface(container);

    const bubble = container.querySelector<HTMLElement>('[data-turn-id="turn-user-1"]');
    expect(bubble?.textContent).toContain(USER_TEXT);
    expect(container.textContent).toContain(FINAL_TEXT);
    for (const marker of MODEL_ONLY) expect(surface).not.toContain(marker);
  });

  it("展开工具卡后只显示工具输出原文，不含 reminder", async () => {
    const container = renderList(buildRenderTurns(segmentsWithDefinition()));
    for (let round = 0; round < 3 && !container.textContent?.includes(TOOL_OUTPUT); round += 1) {
      const toggles = container.querySelectorAll<HTMLElement>(
        '[aria-expanded="false"], [data-turn-id="turn-assistant-1"] button',
      );
      for (const toggle of toggles) await act(async () => toggle.click());
    }

    expect(container.textContent).toContain(TOOL_OUTPUT);
    const surface = renderedSurface(container);
    for (const marker of MODEL_ONLY) expect(surface).not.toContain(marker);
  });
});
