import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { isAnsweredOnPhone } from "../../entities/chat/secretInputKinds";
import { CMD } from "../../platform/commands";

const segments = vi.hoisted(() => ({ byThread: {} as Record<string, ChatSegment[]> }));
const invoked = vi.hoisted(() => [] as Array<{ cmd: string; args: any }>);
const scope = vi.hoisted(() => ({ generation: 1 }));
const submit = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: unknown) => {
    invoked.push({ cmd, args });
    return null;
  }),
}));
vi.mock("../../platform/accountScope", () => ({
  captureAccountScopeToken: () => ({ principalKey: "test" }),
  currentAccountScopeGeneration: () => scope.generation,
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ submitQuestionAnswer: submit }) },
}));
vi.mock("./bridgeView", () => ({ segmentsOf: (id: string) => segments.byThread[id] }));
vi.mock("./bridgeNeeds", () => ({
  findNeedSegment: (_kind: string, rawId: string) => {
    for (const [id, list] of Object.entries(segments.byThread)) {
      const segment = list.find((seg) => seg.metadata?.questionId === rawId);
      if (segment) return { thread: { id, title: id }, segment };
    }
    return null;
  },
}));

const { answerFromPhone, resetSecretFormsForTest, syncSecretForms } =
  await import("./bridgeSecret");

function question(questionId: string, spec: Record<string, unknown>): ChatSegment {
  return {
    id: `seg-${questionId}`,
    threadId: "t1",
    turnId: "turn",
    seqNo: 1,
    createdAt: 1,
    role: "assistant",
    segType: "ask_question",
    content: "",
    metadata: { questionId, questions: [{ id: "s1", question: "Q", options: [], ...spec }] },
  };
}

const need = (questionId: string, expires_at: number | null = null) => ({
  id: `q:${questionId}`,
  conversation_id: "t1",
  conversation_title: "t1",
  created_at: 1,
  title: "Q",
  kind: "question" as const,
  answerable: false,
  timeout_category: "ask_user",
  expires_at,
  untimed: false,
});

const calls = (cmd: string) => invoked.filter((item) => item.cmd === cmd).map((item) => item.args);
const metadataOf = (questionId: string) =>
  (segments.byThread.t1.find((seg) => seg.metadata?.questionId === questionId)?.metadata ??
    {}) as Record<string, unknown>;

beforeEach(() => {
  invoked.length = 0;
  submit.mockClear();
  scope.generation = 1;
  resetSecretFormsForTest();
  segments.byThread = {
    t1: [
      question("k1", {
        inputKind: "secret_env",
        names: ["A_KEY", "B_KEY"],
        existing: ["B_KEY"],
        description: "deploy",
        group: "prod",
        threadId: "t1",
      }),
      question("k2", { inputKind: "credential", domain: "example.com" }),
      question("k3", { inputKind: "plugin_activation", pluginId: "p" }),
      question("k4", { options: [{ label: "yes" }] }),
    ],
  };
});

describe("手机填写密钥类卡片：前端登记与代答（§6.22）", () => {
  it("只登记五种密钥卡，参数取自桌面卡片、不含任何值", () => {
    syncSecretForms([need("k1", 5000), need("k2"), need("k3"), need("k4")]);
    const arms = calls(CMD.MOBILE_SECRET_ARM);
    expect(arms.map((args) => args.card.needId)).toEqual(["q:k1", "q:k2"]);
    expect(arms[0]).toEqual({
      card: {
        needId: "q:k1",
        conversationId: "t1",
        kind: "secret_env",
        title: "Q",
        names: ["A_KEY", "B_KEY"],
        existing: ["B_KEY"],
        description: "deploy",
        group: "prod",
        domain: "",
        host: "",
        profileId: "",
        threadId: "t1",
        expiresAt: 5000,
      },
      scopeToken: { principalKey: "test" },
    });
    expect(arms[1].card).toMatchObject({ kind: "credential", domain: "example.com", names: [] });
  });

  it("同一张卡只登记一次；截止时间变了（切成不限时）再登记一次", () => {
    syncSecretForms([need("k1", 5000)]);
    syncSecretForms([need("k1", 5000)]);
    syncSecretForms([need("k1", null)]);
    expect(calls(CMD.MOBILE_SECRET_ARM).map((args) => args.card.expiresAt)).toEqual([5000, null]);
  });

  it("卡片离开待处理项：桌面先答了 → answered，超时 → expired，切账号 → scope_changed", () => {
    syncSecretForms([need("k1"), need("k2")]);
    metadataOf("k1").answer = '{"answers":[]}';
    metadataOf("k2").answerExpired = true;
    syncSecretForms([]);
    expect(calls(CMD.MOBILE_SECRET_SETTLE)).toEqual([
      { needId: "q:k1", reason: "answered" },
      { needId: "q:k2", reason: "expired" },
    ]);

    invoked.length = 0;
    syncSecretForms([need("k2")]);
    scope.generation = 2;
    syncSecretForms([]);
    expect(calls(CMD.MOBILE_SECRET_SETTLE)).toEqual([{ needId: "q:k2", reason: "scope_changed" }]);
  });

  it("宿主写入成功：用桌面卡片同样的确认标记代答，带 via: phone，标为手机处理", async () => {
    const byPhone = new Set<string>();
    await answerFromPhone(
      {
        need_id: "q:k2",
        conversation_id: "t1",
        kind: "credential",
        outcome: "saved",
        marker: "credential_saved",
        username: "alice",
      },
      byPhone,
    );
    expect(submit).toHaveBeenCalledTimes(1);
    const [questionId, answer, threadId] = submit.mock.calls[0] as [string, string, string];
    expect([questionId, threadId]).toEqual(["k2", "t1"]);
    expect(JSON.parse(answer)).toEqual({
      answers: [{ question_id: "s1", selected: ["credential_saved"], free_text: "alice" }],
      via: "phone",
    });
    expect(isAnsweredOnPhone(answer)).toBe(true);
    expect(byPhone.has("q:k2")).toBe(true);
    expect(calls(CMD.MOBILE_SECRET_SETTLE)).toEqual([
      { needId: "q:k2", reason: "answered_on_phone" },
    ]);
  });

  it("卡片已经答过 / 不是密钥卡：不再代答，但照样了结", async () => {
    metadataOf("k1").answer = '{"answers":[]}';
    const payload = {
      conversation_id: "t1",
      kind: "secret_env" as const,
      outcome: "saved",
      marker: "secret_env_saved",
      username: null,
    };
    await answerFromPhone({ ...payload, need_id: "q:k1" }, new Set());
    await answerFromPhone({ ...payload, need_id: "q:k3" }, new Set());
    expect(submit).not.toHaveBeenCalled();
    expect(calls(CMD.MOBILE_SECRET_SETTLE).map((args) => args.needId)).toEqual(["q:k1", "q:k3"]);
  });
});
