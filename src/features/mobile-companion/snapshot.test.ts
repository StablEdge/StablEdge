import { describe, expect, it } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { answerPayload } from "./bridgeAnswer";
import {
  MESSAGES_BYTE_BUDGET,
  fitInOrder,
  jsonBytes,
  messageWindow,
  messagesOf,
  needsOf,
  parseNeedId,
  pickConversations,
  projectsOf,
  summarizeConversation,
} from "./snapshot";

const thread = (id: string, updatedAt = 1, workspaceUuid: string | null = null): Thread => ({
  id,
  title: `T ${id}`,
  createdAt: 0,
  updatedAt,
  workspaceUuid,
});

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment => ({
  id: `s${++seq}`,
  threadId: "t1",
  turnId: "turn",
  seqNo: seq,
  createdAt: 100 + seq,
  role: "assistant",
  segType: "assistant_final",
  content: "",
  ...partial,
});

describe("needsOf", () => {
  it("lists a pending approval with a command preview", () => {
    const needs = needsOf(thread("t1"), [
      seg({
        segType: "tool_permission",
        metadata: {
          approvalId: "ap1",
          toolName: "terminal",
          toolInput: { command: "rm -rf build" },
          status: "pending",
        },
      }),
    ]);
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({
      id: "a:ap1",
      kind: "approval",
      command: "rm -rf build",
      tool_name: "terminal",
      conversation_id: "t1",
      answerable: true,
    });
  });

  it("skips approvals and questions that are already settled", () => {
    const needs = needsOf(thread("t1"), [
      seg({ segType: "tool_permission", metadata: { approvalId: "a", status: "approved" } }),
      seg({ segType: "tool_permission", metadata: { approvalId: "b", status: "expired" } }),
      seg({ segType: "ask_question", metadata: { questionId: "q", answer: "{}" } }),
      seg({ segType: "ask_question", metadata: { questionId: "r", answerExpired: true } }),
    ]);
    expect(needs).toEqual([]);
  });

  it("marks secret questions as not answerable from the phone", () => {
    const [plain, secret] = needsOf(thread("t1"), [
      seg({
        segType: "ask_question",
        metadata: {
          questionId: "q1",
          questions: [
            {
              id: "a",
              question: "Which?",
              options: [{ label: "X" }, { label: "Y" }],
              allowMultiple: false,
            },
          ],
        },
      }),
      seg({
        segType: "ask_question",
        metadata: {
          questionId: "q2",
          questions: [{ id: "c", question: "Password", options: [], inputKind: "credential" }],
        },
      }),
    ]);
    expect(plain).toMatchObject({
      id: "q:q1",
      kind: "question",
      options: ["X", "Y"],
      answerable: true,
    });
    expect(secret).toMatchObject({ id: "q:q2", answerable: false });
  });
});

describe("summarizeConversation", () => {
  const segments = [
    seg({ role: "user", segType: "user", content: "build the app" }),
    seg({ segType: "assistant_final", content: "Done.\nAll green." }),
    seg({ role: "user", segType: "user", content: "wake", metadata: { systemOrigin: "x" } }),
  ];

  it("takes the latest user ask and reply, ignoring system turns", () => {
    const summary = summarizeConversation({
      thread: thread("t1", 5, "w1"),
      segments,
      streaming: false,
      statusText: null,
      failed: false,
    });
    expect(summary).toMatchObject({
      id: "t1",
      project_id: "w1",
      status: "done",
      ask: "build the app",
      last: "Done. All green.",
      waiting: false,
    });
  });

  it("reports running with the status line, and failed after an error", () => {
    expect(
      summarizeConversation({
        thread: thread("t1"),
        segments,
        streaming: true,
        statusText: "编译中",
        failed: false,
      }),
    ).toMatchObject({ status: "running", now: "编译中" });
    expect(
      summarizeConversation({
        thread: thread("t1"),
        segments,
        streaming: false,
        statusText: null,
        failed: true,
      }).status,
    ).toBe("failed");
  });

  it("waiting：标着 pending 但已过截止时间的确认卡不算，没到期的算", () => {
    useCardTimeoutStore.setState({ confirmedUntimed: [], releasedAt: {}, loaded: true });
    const card = (createdAt: number) =>
      seg({
        segType: "tool_permission",
        createdAt,
        metadata: { approvalId: `ap${createdAt}`, status: "pending", timeoutSeconds: 360 },
      });
    const waiting = (cards: ChatSegment[]) =>
      summarizeConversation({
        thread: thread("t1"),
        segments: cards,
        streaming: false,
        statusText: null,
        failed: false,
      }).waiting;
    expect(waiting([card(Date.now() - 6 * 3600 * 1000)])).toBe(false);
    expect(waiting([card(Date.now())])).toBe(true);
  });
});

describe("messagesOf", () => {
  it("keeps user messages and non-empty replies only", () => {
    const messages = messagesOf([
      seg({ role: "user", segType: "user", content: "hi" }),
      seg({ segType: "thinking", content: "hmm" }),
      seg({ segType: "assistant_final", content: "" }),
      seg({ segType: "assistant_final", content: "hello" }),
    ]);
    // 思考作为过程条目夹在中间（processItems.ts），正文条目照旧。
    expect(messages.map((m) => [m.is_user, m.kind ?? m.text])).toEqual([
      [true, "hi"],
      [false, "thinking"],
      [false, "hello"],
    ]);
  });
});

describe("frame byte budget", () => {
  it("keeps the newest messages within the budget even for long Chinese replies", () => {
    // 40 条、每条 4000 个汉字：不裁的话约 480 KB，远超手机端单帧上限。
    const long = "中".repeat(5000);
    const segments = Array.from({ length: 40 }, () => seg({ content: long }));
    const messages = messagesOf(segments);
    expect(jsonBytes(messages)).toBeLessThanOrEqual(MESSAGES_BYTE_BUDGET);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[messages.length - 1].id).toBe(segments[segments.length - 1].id);
    expect(messages[0].truncated).toBe(true);
    expect(messageWindow(segments).more).toBe(true);
    expect(messageWindow([seg({ content: "短" })])).toEqual({
      messages: [expect.not.objectContaining({ truncated: true })],
      more: false,
    });
  });

  it("always keeps must-have items and fills the rest in order", () => {
    const items = ["a", "b", "c", "d"].map((id) => ({ id, pad: "x".repeat(100) }));
    const kept = fitInOrder(items, 250, (item) => item.id === "d");
    expect(kept.map((item) => item.id)).toEqual(["a", "d"]);
  });
});

describe("helpers", () => {
  it("parses need ids", () => {
    expect(parseNeedId("a:1")).toEqual({ kind: "approval", rawId: "1" });
    expect(parseNeedId("q:x:y")).toEqual({ kind: "question", rawId: "x:y" });
    expect(parseNeedId("a:")).toBeNull();
    expect(parseNeedId("z:1")).toBeNull();
  });

  it("picks recent conversations plus the ones that must stay visible", () => {
    const threads = [thread("old", 1), thread("new", 3), thread("mid", 2)];
    const picked = pickConversations(threads, (t) => t.id === "old", 1);
    expect(picked.map((t) => t.id)).toEqual(["new", "old"]);
  });

  it("counts conversations per project", () => {
    const projects = projectsOf(
      [
        { uuid: "w1", name: "A", is_pinned: true },
        { uuid: "w2", name: "B" },
      ],
      [thread("1", 1, "w1"), thread("2", 1, "w1"), thread("3", 1, null)],
      { w2: [{ id: "f", name: "F", icon: "bug", color: "danger", pinned: false }] },
    );
    expect(projects).toEqual([
      { id: "w1", name: "A", count: 2, kind: "local", pinned: true, folders: [] },
      {
        id: "w2",
        name: "B",
        count: 0,
        kind: "local",
        pinned: false,
        folders: [{ id: "f", name: "F", icon: "bug", color: "danger", pinned: false }],
      },
    ]);
  });

  it("builds the same answer JSON as the desktop question card", () => {
    const questions = [
      { id: "a", question: "Pick", options: ["X", "Y"], allow_multiple: false },
      { id: "b", question: "Why", options: [], allow_multiple: false },
    ];
    expect(JSON.parse(answerPayload(questions, { a: "X", b: "because" }) ?? "")).toEqual({
      answers: [
        { question_id: "a", selected: ["X"], free_text: "" },
        { question_id: "b", selected: [], free_text: "because" },
      ],
    });
    // 单题可以只回字符串。
    expect(JSON.parse(answerPayload([questions[0]], "Y") ?? "").answers[0].selected).toEqual(["Y"]);
    // 有题没答：拒绝，不替用户交半份答卷。
    expect(answerPayload(questions, { a: "X" })).toBeNull();
  });
});
