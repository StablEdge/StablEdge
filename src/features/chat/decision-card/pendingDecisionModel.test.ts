import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { makeMirror, makeQuestion } from "../master-slave/question/questionTestFixtures";
import {
  describeDecisionSegment,
  isWaitingDecisionSegment,
  questionDecisions,
  segmentDecisions,
  threadSegmentDecisions,
} from "./pendingDecisionModel";

function seg(
  id: string,
  seqNo: number,
  segType: ChatSegment["segType"],
  metadata: Record<string, unknown> = {},
): ChatSegment {
  return {
    id,
    threadId: "t",
    turnId: "turn-1",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType,
    content: "",
    metadata,
  };
}

const shell = (id: string, seqNo: number, status?: string) =>
  seg(id, seqNo, "tool_permission", {
    approvalId: `t:shell_execute:${id}`,
    toolName: "shell_execute",
    toolInput: { command: "npm run build\n  --verbose" },
    ...(status ? { status } : {}),
  });
const ask = (id: string, seqNo: number, extra: Record<string, unknown> = {}) =>
  seg(id, seqNo, "ask_question", {
    questionId: `q-${id}`,
    questions: [{ id: "1", question: "用哪个签名证书？", options: [], allowMultiple: false }],
    ...extra,
  });

describe("threadSegmentDecisions", () => {
  const plain = (id: string, seqNo: number) => seg(id, seqNo, "assistant_final");

  it("与 segmentDecisions([...live, ...paged]) 同口径：实时段优先、按 seqNo 排", () => {
    const live = [plain("t1", 1), ask("q1", 5, { answer: "已答" }), shell("c2", 7)];
    const paged = [shell("c0", 2), ask("q1", 5), plain("t2", 3), ask("q3", 4)];
    const expected = segmentDecisions([...live, ...paged]);
    const actual = threadSegmentDecisions(live, paged);
    expect(actual).toEqual(expected);
    // q1 在实时段里已答，历史页里的旧状态不算
    expect(actual.map((item) => item.id)).toEqual(["c0", "q3", "c2"]);
  });

  it("读不到题目的提问卡空壳（崩溃重启后）不计数", () => {
    const empty = seg("q0", 2, "ask_question", { questionId: "q-q0" });
    const blank = ask("q9", 3, { questions: [], question: "  " });
    const decisions = threadSegmentDecisions([empty, blank, ask("q1", 4)], []);
    expect(decisions.map((item) => item.id)).toEqual(["q1"]);
  });

  it("两边都等待的同一张卡只计一次，取实时段的内容", () => {
    const live = [ask("q1", 5, { questions: [{ id: "1", question: "新问题" }] })];
    const paged = [ask("q1", 5)];
    const decisions = threadSegmentDecisions(live, paged);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].summary).toBe("新问题");
    expect(decisions).toEqual(segmentDecisions([...live, ...paged]));
  });

  it("标着 pending 但已过截止时间的确认卡不进提醒条；没到期的照进", () => {
    useCardTimeoutStore.setState({ confirmedUntimed: [], releasedAt: {}, loaded: true });
    const now = 1_700_000_000_000;
    const timed = (id: string, seqNo: number, createdAt: number) => ({
      ...shell(id, seqNo, "pending"),
      createdAt,
      metadata: { ...shell(id, seqNo, "pending").metadata, timeoutSeconds: 360 },
    });
    const stale = timed("c-stale", 1, now - 6 * 3600 * 1000);
    const fresh = timed("c-fresh", 2, now - 1000);
    expect(isWaitingDecisionSegment(stale, now)).toBe(false);
    expect(isWaitingDecisionSegment(fresh, now)).toBe(true);
    const live = [{ ...stale, createdAt: Date.now() - 6 * 3600 * 1000 }];
    const ids = threadSegmentDecisions(live, [{ ...fresh, createdAt: Date.now() }]).map(
      (d) => d.id,
    );
    expect(ids).toEqual(["c-fresh"]);
  });

  it("非卡段缺 metadata 也不出错", () => {
    const bare = { ...plain("t", 1), metadata: undefined };
    expect(isWaitingDecisionSegment(bare)).toBe(false);
    expect(threadSegmentDecisions([bare], [])).toEqual([]);
  });
});

describe("isWaitingDecisionSegment", () => {
  it("确认卡：缺 status 或 pending 算等待，其余结局不算", () => {
    expect(isWaitingDecisionSegment(shell("a", 1))).toBe(true);
    expect(isWaitingDecisionSegment(shell("a", 1, "pending"))).toBe(true);
    for (const status of ["approved", "denied", "expired"]) {
      expect(isWaitingDecisionSegment(shell("a", 1, status))).toBe(false);
    }
  });

  it("确认卡状态走统一状态表：新写法 waiting 也算等待，认不出的按已结束处理", () => {
    expect(isWaitingDecisionSegment(shell("a", 1, "waiting"))).toBe(true);
    expect(isWaitingDecisionSegment(shell("a", 1, "mystery"))).toBe(false);
  });

  it("提问卡：有答案、已过期、已转为消息都不算等待", () => {
    expect(isWaitingDecisionSegment(ask("a", 1))).toBe(true);
    expect(isWaitingDecisionSegment(ask("a", 1, { answer: "证书 A" }))).toBe(false);
    expect(isWaitingDecisionSegment(ask("a", 1, { answerExpired: true }))).toBe(false);
    expect(isWaitingDecisionSegment(ask("a", 1, { answerForwarded: true }))).toBe(false);
  });

  it("不是卡片的段一律不算", () => {
    expect(isWaitingDecisionSegment(seg("x", 1, "assistant_final"))).toBe(false);
    expect(isWaitingDecisionSegment(seg("y", 2, "tool_call"))).toBe(false);
  });
});

describe("describeDecisionSegment", () => {
  it("确认卡：按工具名取卡片标题，摘要取命令并压成一行", () => {
    expect(describeDecisionSegment(shell("a", 1))).toEqual({
      titleKey: "permission.shell",
      summary: "npm run build --verbose",
    });
  });

  it("确认卡：认不出的工具用通用标题；没有命令时依次取操作名、路径", () => {
    const generic = seg("g", 1, "tool_permission", {
      toolName: "mystery_tool",
      toolInput: { action_name: "清理缓存", path: "D:/x" },
    });
    expect(describeDecisionSegment(generic)).toEqual({
      titleKey: "permission.generic",
      summary: "清理缓存",
    });
    const file = seg("f", 2, "tool_permission", {
      toolName: "text_file",
      toolInput: { path: "src/a.ts" },
    });
    expect(describeDecisionSegment(file)).toEqual({
      titleKey: "permission.fileEdit",
      summary: "src/a.ts",
    });
    const bare = seg("b", 3, "tool_permission", { toolName: "mystery_tool", toolInput: "oops" });
    expect(describeDecisionSegment(bare).summary).toBe("");
  });

  it("提问卡：按首题 input_kind 取标题，摘要是首题原文；旧段只有 question 时用它", () => {
    expect(describeDecisionSegment(ask("a", 1))).toEqual({
      titleKey: "question.title",
      summary: "用哪个签名证书？",
    });
    const credential = ask("c", 2, {
      questions: [{ id: "1", question: "登录 github.com", inputKind: "credential" }],
    });
    expect(describeDecisionSegment(credential).titleKey).toBe("question.credential.title");
    const plugin = ask("p", 3, {
      questions: [{ id: "1", question: "接入 PC 控制", inputKind: "plugin_activation" }],
    });
    expect(describeDecisionSegment(plugin).titleKey).toBe("question.pluginActivation.title");
    const legacy = seg("l", 4, "ask_question", { question: "旧版\n单题" });
    expect(describeDecisionSegment(legacy)).toEqual({
      titleKey: "question.title",
      summary: "旧版 单题",
    });
  });
});

describe("segmentDecisions", () => {
  it("只留等待中的卡，按 seqNo 排；两页里重复的段只算一次", () => {
    const first = shell("p1", 5);
    const decisions = segmentDecisions([
      ask("q1", 9),
      first,
      shell("done", 3, "approved"),
      seg("text", 4, "assistant_final"),
      first,
    ]);
    expect(decisions.map((item) => item.id)).toEqual(["p1", "q1"]);
    expect(decisions[0]).toMatchObject({
      label: { kind: "key", key: "permission.shell" },
      summary: "npm run build --verbose",
      target: { kind: "segment", threadId: "t", segmentId: "p1" },
    });
  });

  it("注册表认得的卡用注册表的标题和摘要，认不出的落回适配层；声明不可导航的不进提醒条", () => {
    const resolve = (segment: ChatSegment) =>
      segment.id === "reg"
        ? { titleKey: "question.credential.title", summary: "github.com", navigable: true }
        : segment.id === "hidden"
          ? { titleKey: "x", summary: "", navigable: false }
          : null;
    const decisions = segmentDecisions([ask("reg", 1), ask("hidden", 2), shell("p1", 3)], resolve);
    expect(decisions.map((item) => item.id)).toEqual(["reg", "p1"]);
    expect(decisions[0]).toMatchObject({
      label: { kind: "key", key: "question.credential.title" },
      summary: "github.com",
    });
    expect(decisions[1]?.label).toEqual({ kind: "key", key: "permission.shell" });
  });

  it("同一段以先出现的那份为准：实时流里已处理，历史页里的旧等待状态不再算", () => {
    const decisions = segmentDecisions([shell("p1", 5, "approved"), shell("p1", 5)]);
    expect(decisions).toEqual([]);
  });
});

describe("questionDecisions", () => {
  it("只留待处理的；镜像用卡片标题与摘录，普通问题用编号加标题；按创建时间排", () => {
    const decisions = questionDecisions("m", [
      makeQuestion({ id: "plain", no: 4, title: "要不要\n备份", created_at_ms: 30 }),
      makeMirror({ id: "cmd", created_at_ms: 10, source_excerpt: "npm run build" }),
      makeQuestion({ id: "old", status: "answered", created_at_ms: 1 }),
    ]);
    expect(decisions.map((item) => item.id)).toEqual(["cmd", "plain"]);
    expect(decisions[0]).toMatchObject({
      label: { kind: "key", key: "permission.shell" },
      summary: "npm run build",
      target: { kind: "mirror" },
    });
    expect(decisions[1]).toMatchObject({
      label: { kind: "text", text: "Q-4" },
      summary: "要不要 备份",
      target: { kind: "question", masterId: "m" },
    });
  });
});
