/**
 * `UPSTREAM_TOOL_CALL_INVALID`：失败尝试已外发的段由 `token_retract(scope=attempt)` 撤回。
 *
 * 锁的不变量：
 * 1. 自动重试成功后，本轮只剩重试那次的输出（失败尝试的正文 / 思考 / 半截工具调用都不在）；
 * 2. 重试后仍失败，error 收尾交给 scheduleSave 的段里没有失败尝试的任何内容，用户气泡保留；
 * 3. 缺省 scope 的 token_retract（plugin_guard）仍只撤正文与思考，不动工具段；
 * 4. 目录策略：可重试、暂停队列，文案只按 code 选，不看 details。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../i18n/locales/en-US/chat.json";
import zhCN from "../../i18n/locales/zh-CN/chat.json";
import type { ChatSegment } from "../../entities/chat/types";
import { DAB_ERROR_CODE } from "../../entities/errors/dabErrorCodes";
import { decideDabError } from "../../entities/errors/dabErrorPolicy";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { createStreamLocalState, handleStreamEvent, type StreamContext } from "./index";
import { TOKEN_RETRACT_SCOPE_ATTEMPT } from "./streamSegments";
import { flushStreamText } from "./streamTextBuffer";

vi.mock("../chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("./streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyPendingApproval: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-1";
const USER_TURN = "turn-user-1";
const TURN = "turn-assistant-1";
const FAILED_ITERATION = "it-1";
const CODE = DAB_ERROR_CODE.UPSTREAM_TOOL_CALL_INVALID;
const PARTIAL_TEXT = "我先读一下文件";
const PARTIAL_THINKING = "需要调用工具";

function createCtx() {
  const state = {
    segmentsByThread: {
      [TID]: [
        createSegment(TID, USER_TURN, 1, "user", "user", "帮我看看这个文件"),
        createSegment(TID, TURN, 2, "assistant", "assistant_final", ""),
      ],
    },
    statusTextByThread: {},
    streamingByThread: { [TID]: true },
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const scheduleSave = vi.fn<(threadId: string, segments: ChatSegment[]) => void>();
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave,
  } as unknown as StreamContext;
  return { state, ctx, scheduleSave, local: createStreamLocalState() };
}

type Harness = ReturnType<typeof createCtx>;

function send(h: Harness, evt: Record<string, unknown>) {
  handleStreamEvent(evt, h.ctx, h.local);
}

/** 一次失败尝试外发的内容：思考、正文、半截（无名）工具调用。 */
function streamFailedAttempt(h: Harness) {
  const iteration = { model_iteration_id: FAILED_ITERATION };
  send(h, { type: "thinking", content: PARTIAL_THINKING, ...iteration });
  send(h, { type: "token", content: PARTIAL_TEXT, ...iteration });
  send(h, { type: "tool_delta", call_id: "c-bad", name: "", args: '{"path":', ...iteration });
  send(h, { type: "token_retract", scope: TOKEN_RETRACT_SCOPE_ATTEMPT, ...iteration });
}

/** DAB efc0f44 契约的 error 帧；upstream_service 用占位值，判断只看 code。 */
function errorFrame(): Record<string, unknown> {
  return {
    type: "error",
    error: "upstream returned a tool_use block with an empty name",
    code: CODE,
    message: "upstream returned a tool_use block with an empty name",
    retryable: true,
    upstream_service: "any-upstream",
    details: { reason: "empty_tool_name", block_index: 1 },
    request_id: "req-1",
    attempt_id: "att-1",
    revisions: { skill_catalog: 7 },
  };
}

function hasFailedAttemptContent(segments: ChatSegment[]): boolean {
  return segments.some(
    (s) =>
      s.content.includes(PARTIAL_TEXT) ||
      s.content.includes(PARTIAL_THINKING) ||
      s.toolCallId === "c-bad" ||
      s.modelIterationId === FAILED_ITERATION,
  );
}

describe("token_retract(scope=attempt)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    flushStreamText(TID);
  });

  it("自动重试成功后只剩重试那次的输出", () => {
    const h = createCtx();
    streamFailedAttempt(h);
    send(h, { type: "llm_retry", attempt: 1, max_attempts: 1, code: CODE });
    send(h, { type: "token", content: "文件内容如下", model_iteration_id: "it-2" });
    send(h, { type: "done" });

    const saved = h.scheduleSave.mock.calls.at(-1)?.[1] ?? [];
    expect(hasFailedAttemptContent(saved)).toBe(false);
    const assistant = saved.filter((s) => s.turnId === TURN);
    expect(assistant.map((s) => [s.segType, s.content])).toEqual([
      ["assistant_final", "文件内容如下"],
    ]);
    expect(saved.find((s) => s.turnId === USER_TURN)?.content).toBe("帮我看看这个文件");
    expect(h.local.toolDeltaStates.has("c-bad")).toBe(false);
    expect(h.local.lastActiveToolCallId).toBe("");
  });

  it("重试后仍失败：落盘的段里没有失败尝试的内容，用户气泡保留", () => {
    const h = createCtx();
    streamFailedAttempt(h);
    send(h, { type: "llm_retry", attempt: 1, max_attempts: 1, code: CODE });
    streamFailedAttempt(h);
    send(h, errorFrame());

    const saved = h.scheduleSave.mock.calls.at(-1)?.[1] ?? [];
    expect(hasFailedAttemptContent(saved)).toBe(false);
    expect(saved.filter((s) => s.turnId === TURN)).toEqual([]);
    expect(saved.map((s) => s.turnId)).toEqual([USER_TURN]);
    // 错误条按 code 选文案；details / request_id 不进段。
    expect(h.state.errorNoticeByThread[TID]).toMatchObject({ detail: { code: CODE } });
    expect(JSON.stringify(saved)).not.toContain("empty_tool_name");
  });

  it("不碰其它迭代已完成的工具调用与结果", () => {
    const h = createCtx();
    send(h, { type: "token", content: "先读", model_iteration_id: "it-0" });
    send(h, {
      type: "tool_start",
      tool: "read",
      call_id: "c0",
      input: "{}",
      model_iteration_id: "it-0",
    });
    send(h, {
      type: "tool_result",
      tool: "read",
      call_id: "c0",
      output: "ok",
      model_iteration_id: "it-0",
    });
    streamFailedAttempt(h);

    const segs = h.state.segmentsByThread[TID];
    expect(hasFailedAttemptContent(segs)).toBe(false);
    expect(segs.filter((s) => s.toolCallId === "c0").map((s) => s.segType)).toEqual([
      "tool_call",
      "tool_result",
    ]);
    expect(segs.some((s) => s.content === "先读")).toBe(true);
  });

  it("缺省 scope 仍只撤正文与思考，工具段保留", () => {
    const h = createCtx();
    send(h, { type: "token", content: "被驳回", model_iteration_id: FAILED_ITERATION });
    send(h, {
      type: "tool_start",
      tool: "read",
      call_id: "c1",
      input: "{}",
      model_iteration_id: FAILED_ITERATION,
    });
    send(h, { type: "token_retract", model_iteration_id: FAILED_ITERATION });

    const segs = h.state.segmentsByThread[TID];
    expect(segs.some((s) => s.content === "被驳回")).toBe(false);
    expect(segs.some((s) => s.toolCallId === "c1" && s.segType === "tool_call")).toBe(true);
    expect(h.local.pendingToolCalls.has("c1")).toBe(true);
  });
});

describe("UPSTREAM_TOOL_CALL_INVALID 目录策略", () => {
  it("可重试且暂停队列", () => {
    expect(decideDabError({ code: CODE, retryable: true })).toMatchObject({
      known: true,
      canRetry: true,
      pausesQueue: true,
      textKey: "errors.codes.upstreamToolCallInvalid",
    });
  });

  it("zh-CN / en-US 文案", () => {
    expect(zhCN["errors.codes.upstreamToolCallInvalid"]).toBe(
      "模型返回了无效的工具调用，这一轮没有生效，可以重试。",
    );
    expect(enUS["errors.codes.upstreamToolCallInvalid"]).toBe(
      "The model returned an invalid tool call, so this turn had no effect. You can retry.",
    );
  });
});
