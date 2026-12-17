import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnownThreadQuestion } from "../master-slave/question/questionApi";
import { makeMirror, makeQuestion } from "../master-slave/question/questionTestFixtures";
import type { PendingDecision } from "./pendingDecisionModel";

const requestReveal = vi.fn();
const revealMirror = vi.fn((_question: KnownThreadQuestion) => Promise.resolve(true));
const openQuestionPanel = vi.fn();
const requestQuestionFocus = vi.fn();

vi.mock("../../conversation-find/conversationFindStore", () => ({
  useConversationFindStore: { getState: () => ({ requestReveal }) },
}));
vi.mock("../master-slave/question/mirrorReveal", () => ({
  revealMirror: (question: KnownThreadQuestion) => revealMirror(question),
}));
vi.mock("../master-slave/question/questionNavigation", () => ({
  openQuestionPanel: (masterId: string) => openQuestionPanel(masterId),
}));
vi.mock("../master-slave/question/questionFocus", () => ({
  requestQuestionFocus: (id: string) => requestQuestionFocus(id),
}));

const { revealDecision } = await import("./revealDecision");

function decision(target: PendingDecision["target"]): PendingDecision {
  return { id: "d", label: { kind: "text", text: "Q-1" }, summary: "", order: 0, target };
}

/** 定位是异步的：等挂起的 Promise 回调都跑完。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  revealMirror.mockImplementation(() => Promise.resolve(true));
});

describe("revealDecision", () => {
  it("本对话消息流里的卡：按段 id 交给对话内搜索定位高亮", () => {
    revealDecision(decision({ kind: "segment", threadId: "t", segmentId: "seg-9" }));
    expect(requestReveal).toHaveBeenCalledWith("t", "seg-9");
    expect(revealMirror).not.toHaveBeenCalled();
  });

  it("卡片镜像：走镜像定位（切到卡片所在对话）", () => {
    const mirror = makeMirror();
    revealDecision(decision({ kind: "mirror", question: mirror }));
    expect(revealMirror).toHaveBeenCalledWith(mirror);
    expect(openQuestionPanel).not.toHaveBeenCalled();
  });

  it("普通问题没有提问卡：打开待确定并定位到这一题", async () => {
    const question = makeQuestion({ id: "tq_7" });
    revealDecision(decision({ kind: "question", masterId: "m", question }));
    await flush();
    expect(revealMirror).not.toHaveBeenCalled();
    expect(openQuestionPanel).toHaveBeenCalledWith("m");
    expect(requestQuestionFocus).toHaveBeenCalledWith("tq_7");
  });

  it("有提问卡先定位卡；卡找不到时退回待确定", async () => {
    const question = makeQuestion({ id: "tq_8", source_kind: "agent_card", via_card_id: "card-1" });
    revealDecision(decision({ kind: "question", masterId: "m", question }));
    await flush();
    expect(revealMirror).toHaveBeenCalledWith(question);
    expect(openQuestionPanel).not.toHaveBeenCalled();

    revealMirror.mockImplementation(() => Promise.resolve(false));
    revealDecision(decision({ kind: "question", masterId: "m", question }));
    await flush();
    expect(openQuestionPanel).toHaveBeenCalledWith("m");
    expect(requestQuestionFocus).toHaveBeenCalledWith("tq_8");
  });
});
