import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const store = {
  untimed: [] as string[],
  toggle: vi.fn(async (category: string, untimed: boolean) => {
    store.untimed = untimed
      ? [...store.untimed, category]
      : store.untimed.filter((c) => c !== category);
  }),
};
vi.mock("../../stores/cardTimeoutStore", () => ({
  useCardTimeoutStore: { getState: () => store },
}));
const segmentsByThread: Record<string, ChatSegment[]> = {};
vi.mock("./bridgeView", () => ({
  segmentsOf: (threadId: string) => segmentsByThread[threadId],
}));

const {
  approvalCategory,
  EXPIRY_GRACE_MS,
  handleCardTimeoutSet,
  nextDeadline,
  resetTimeoutForTest,
  timedNeedsOf,
} = await import("./bridgeTimeout");
const { needFrames } = await import("./bridgeNeeds");

const thread = { id: "t1", title: "对话" };
const approval = (metadata: Record<string, unknown>): ChatSegment => ({
  id: "s1",
  threadId: "t1",
  turnId: "a",
  seqNo: 1,
  createdAt: 1_000_000,
  role: "assistant",
  segType: "tool_permission",
  content: "",
  metadata: { approvalId: "ap1", status: "pending", toolName: "terminal", ...metadata },
});
const question = (metadata: Record<string, unknown>): ChatSegment => ({
  ...approval({}),
  segType: "ask_question",
  metadata: { questionId: "q1", question: "选哪个", ...metadata },
});

beforeEach(() => {
  store.untimed = [];
  resetTimeoutForTest();
  for (const key of Object.keys(segmentsByThread)) delete segmentsByThread[key];
  // 段的 createdAt 是 1_000_000：把“现在”放在发卡那一刻。
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("approvalCategory", () => {
  it("infers like ToolPermissionCard when the event has no category", () => {
    expect(approvalCategory({ timeoutCategory: "browser" })).toBe("browser");
    expect(approvalCategory({ toolName: "terminal", toolInput: { action: "execute" } })).toBe(
      "shell",
    );
    expect(approvalCategory({ kind: "file_edit" })).toBe("file_edit");
    expect(approvalCategory({ sessionKey: "plugin_worker" })).toBe("install");
    expect(approvalCategory({ toolName: "skill_install" })).toBe("install");
    expect(approvalCategory({ kind: "ability_install" })).toBe("install");
    expect(approvalCategory({ sessionKey: "mcp_install" })).toBe("install");
    expect(approvalCategory({ toolName: "memory" })).toBe("other");
  });
});

describe("timed needs", () => {
  it("gives the deadline from createdAt and drops it for good once untimed", () => {
    const seg = approval({ toolInput: { action: "execute" }, timeoutSeconds: 60 });
    expect(timedNeedsOf(thread, [seg])[0]).toMatchObject({
      timeout_category: "shell",
      expires_at: 1_060_000,
      untimed: false,
    });
    store.untimed = ["shell"];
    expect(timedNeedsOf(thread, [seg])[0]).toMatchObject({ expires_at: null, untimed: true });
    // sidecar 撤掉的截止时间不会因为改回限时而恢复。
    store.untimed = [];
    expect(timedNeedsOf(thread, [seg])[0]).toMatchObject({ expires_at: null, untimed: false });
  });

  it("defaults questions to ask_user and gives null without a limit", () => {
    expect(timedNeedsOf(thread, [question({})])[0]).toMatchObject({
      timeout_category: "ask_user",
      expires_at: null,
      untimed: false,
    });
  });

  it("pushes need.updated when only the timeout fields change", () => {
    const seg = question({ timeoutSeconds: 30 });
    const before = timedNeedsOf(thread, [seg]);
    store.untimed = ["ask_user"];
    const after = timedNeedsOf(thread, [seg]);
    const frames = needFrames(new Map(before.map((n) => [n.id, n])), after, () => false);
    expect(frames).toEqual([["need.updated", { need: after[0] }]]);
  });
});

describe("past the deadline while the turn is still running", () => {
  it("drops the card after the deadline and reports need.closed(expired)", () => {
    const seg = question({ timeoutSeconds: 30 });
    segmentsByThread.t1 = [seg];
    const before = timedNeedsOf(thread, [seg]);
    expect(before).toHaveLength(1);
    expect(nextDeadline(before)).toBe(1_030_000 + EXPIRY_GRACE_MS);

    // 刚到点：还在余量里，等 sidecar 的取消先到。
    vi.setSystemTime(1_030_000);
    expect(timedNeedsOf(thread, [seg])).toHaveLength(1);

    // 过了余量：桌面还没标 answerExpired，也当失效。
    vi.setSystemTime(1_030_000 + EXPIRY_GRACE_MS);
    const after = timedNeedsOf(thread, [seg]);
    expect(after).toEqual([]);
    expect(nextDeadline(after)).toBeNull();
    const frames = needFrames(new Map(before.map((n) => [n.id, n])), after, () => false);
    expect(frames).toEqual([
      ["need.closed", { need_id: before[0]!.id, resolution: "expired", by: "timeout" }],
    ]);
  });

  it("keeps untimed and unlimited cards, and answered ones still close as answered", () => {
    const untimedSeg = approval({ toolInput: { action: "execute" }, timeoutSeconds: 5 });
    store.untimed = ["shell"];
    const plain = question({ questionId: "q2" });
    vi.setSystemTime(10_000_000);
    expect(timedNeedsOf(thread, [untimedSeg, plain]).map((n) => n.id)).toHaveLength(2);
    expect(nextDeadline(timedNeedsOf(thread, [untimedSeg, plain]))).toBeNull();

    store.untimed = [];
    resetTimeoutForTest();
    vi.setSystemTime(1_000_000);
    const seg = question({ timeoutSeconds: 30 });
    const before = timedNeedsOf(thread, [seg]);
    segmentsByThread.t1 = [question({ timeoutSeconds: 30, answer: "A" })];
    vi.setSystemTime(2_000_000);
    const frames = needFrames(new Map(before.map((n) => [n.id, n])), [], () => true);
    expect(frames).toEqual([
      ["need.closed", { need_id: before[0]!.id, resolution: "answered", by: "phone" }],
    ]);
  });
});

describe("card_timeout.set", () => {
  it("toggles like the card switch and rejects unknown categories", async () => {
    expect(await handleCardTimeoutSet({ category: "shell", untimed: true })).toEqual({ ok: true });
    expect(store.toggle).toHaveBeenCalledWith("shell", true);
    expect(await handleCardTimeoutSet({ category: "nope", untimed: true })).toMatchObject({
      code: "bad_request",
    });
    expect(await handleCardTimeoutSet({ category: "shell" })).toMatchObject({
      code: "bad_request",
    });
  });
});
