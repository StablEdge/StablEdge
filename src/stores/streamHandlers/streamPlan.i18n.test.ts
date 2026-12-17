/**
 * 门禁：英文界面下 Plan 流程的状态行、执行气泡、确认通知里不出现中文（Plan 模式优化方案 §4.3）。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { i18n, initI18n } from "../../i18n";
import type { ChatState } from "../chatState";
import { localizedStatus } from "../../components/Chat/chatCards/localizedStatus";
import { handleAwaitUserConfirm, handlePlanExecuteStarted, handlePlanStart } from "./streamPlan";
import { handleLlmRetry, RETRY_SOURCE } from "./streamMisc";
import type { StreamContext } from "./streamSegments";

vi.mock("./streamNotifications", () => ({ notifyPlanConfirmation: vi.fn() }));

const CJK_RE = /[\u3400-\u9fff]/;
const PLAN_GENERATING_KEY = "plan.statusLine.generating";
/** sidecar `plan_stream_constants.PLAN_STATUS_GENERATING`：status 帧原样进状态条。 */
const SIDECAR_GENERATING_STATUS = `@i18n:${PLAN_GENERATING_KEY}`;

function createCtx() {
  const state = {
    segmentsByThread: { t1: [] },
    statusText: null,
    statusTextByThread: {},
    activeThreadId: "t1",
  } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId: "t1",
    assistantTurnId: "a1",
    get: () => state,
    set: (partial) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

describe("Plan 流程英文界面", () => {
  beforeAll(async () => {
    await initI18n("en-US");
  });

  const t = (key: string, options?: Record<string, unknown>) =>
    i18n.t(key, { ns: "chat", ...options });

  it.each([
    ["plan_start", (ctx: StreamContext) => handlePlanStart(ctx)],
    ["await_user_confirm", (ctx: StreamContext) => handleAwaitUserConfirm(ctx)],
    [
      "plan_execute_started",
      (ctx: StreamContext) =>
        handlePlanExecuteStarted(
          { plan: { plan_id: "p", title: "T", summary: "", todos: [] } },
          ctx,
        ),
    ],
    [
      "llm_retry(source=plan)",
      (ctx: StreamContext) =>
        handleLlmRetry({ source: RETRY_SOURCE.PLAN, attempt: 1, max_attempts: 3 }, ctx),
    ],
  ])("%s 的状态行是 i18n 引用，英文渲染不含中文", (_name, run) => {
    const { state, ctx } = createCtx();
    run(ctx);
    const status = state.statusTextByThread.t1 ?? "";
    expect(status.startsWith("@i18n:")).toBe(true);
    const rendered = localizedStatus(status, t as never);
    expect(rendered).not.toMatch(CJK_RE);
    expect(rendered).not.toBe(t("status.thinking"));
  });

  it("sidecar 的生成中 status 帧同样按当前语言显示", () => {
    const rendered = localizedStatus(SIDECAR_GENERATING_STATUS, t as never);
    expect(rendered).toBe(t(PLAN_GENERATING_KEY));
    expect(rendered).not.toBe(PLAN_GENERATING_KEY);
    expect(rendered).not.toMatch(CJK_RE);
  });

  it("执行气泡与确认通知文案有英文", () => {
    for (const key of [
      "plan.executeDisplay",
      "plan.notify.body",
      "plan.status.handedOff",
      "plan.status.superseded",
    ]) {
      const text = t(key);
      expect(text).not.toBe(key);
      expect(text).not.toMatch(CJK_RE);
    }
  });
});
