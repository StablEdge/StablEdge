/** 任务详情的纯逻辑：标题旁的来源、交付说明取哪一条、打回原因什么时候有、历史里的「谁」。 */
import { describe, expect, it } from "vitest";
import type { IssueDetail, IssueHistoryEntry, IssueRecord } from "../../../generated/commands";
import { colleagueInfoOf, type IssueColleagueInfoLocal } from "../colleague/kindGuards";
import { assignedOutIssue, receivedIssue } from "../colleague/receivedTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { DETAIL_KEY } from "./detailConstants";
import { deliveryNote, detailOrigin, historyActor, returnReason } from "./detailLogic";

/** 改派任务映射里的几个字段。 */
function withInfo(issue: IssueRecord, patch: Partial<IssueColleagueInfoLocal>): IssueRecord {
  const info = colleagueInfoOf(issue);
  if (!info) throw new Error("样例没有派任务映射");
  return { ...issue, colleague: { ...info, ...patch } } as IssueRecord;
}

function entry(id: string, kind: string, text: string, at: number): IssueHistoryEntry {
  return { id, at, actor: "agent:thread-exec", kind, text };
}

function detailOf(issue: IssueRecord, history: IssueHistoryEntry[] = []): IssueDetail {
  return { issue, links: [], history, mandate: null };
}

describe("detailOrigin", () => {
  it("同事派来的写派发人，自己建的写自建，我派出去的也算自建", () => {
    expect(detailOrigin(receivedIssue("accepted"))).toEqual({ kind: "assigned", name: "Alice" });
    expect(detailOrigin(issueRecord())).toEqual({ kind: "own" });
    expect(detailOrigin(assignedOutIssue("accepted"))).toEqual({ kind: "own" });
  });

  it("待接入接进来的不写来源", () => {
    expect(detailOrigin(issueRecord({ intakeId: "intake-1" }))).toBeNull();
  });
});

describe("deliveryNote", () => {
  const HISTORY = [
    entry("h1", "submitted", "第一次交付", 3),
    entry("h2", "note", "中间的备注", 5),
    entry("h3", "submitted", "第二次交付", 7),
    entry("h4", "submitted", "   ", 9),
  ];

  it("同事任务已交回：取交回说明和交回时间", () => {
    const handedBack = withInfo(receivedIssue("submitted"), {
      submittedSummary: "三张截图都换好了",
      statusAt: 42,
    });
    expect(deliveryNote(detailOf(handedBack, HISTORY))).toEqual({
      text: "三张截图都换好了",
      at: 42,
    });
    const unknownTime = withInfo(handedBack, { statusAt: 0 });
    expect(deliveryNote(detailOf(unknownTime))?.at).toBeNull();
  });

  it("交回说明只在已交回时算：被打回后不拿上一轮的说明", () => {
    const returned = withInfo(receivedIssue("returned"), { submittedSummary: "上一轮的说明" });
    expect(deliveryNote(detailOf(returned))).toBeNull();
  });

  it("Agent 交付之后：取最近一次有内容的交付", () => {
    for (const status of ["awaiting_review", "awaiting_agent_review", "ended"] as const) {
      const issue = issueRecord({ status });
      expect(deliveryNote(detailOf(issue, HISTORY))).toEqual({ text: "第二次交付", at: 7 });
    }
  });

  it("还在做、被打回重做、越档待批时不显示上一轮的交付", () => {
    expect(deliveryNote(detailOf(issueRecord({ status: "running" }), HISTORY))).toBeNull();
    const escalating = issueRecord({ status: "awaiting_review", escalationTier: "commit" });
    expect(deliveryNote(detailOf(escalating, HISTORY))).toBeNull();
  });

  it("没有交付记录时为空", () => {
    const issue = issueRecord({ status: "awaiting_review" });
    expect(deliveryNote(detailOf(issue, [entry("h1", "note", "备注", 1)]))).toBeNull();
  });
});

describe("returnReason", () => {
  it("同事派给我、被打回、对方写了原因时才有", () => {
    const returned = withInfo(receivedIssue("returned"), { reason: "缺一张截图" });
    expect(returnReason(returned)).toBe("缺一张截图");
    expect(returnReason(receivedIssue("returned"))).toBeNull();
    expect(returnReason(withInfo(receivedIssue("accepted"), { reason: "旧原因" }))).toBeNull();
  });

  it("我派出去的、普通任务都没有", () => {
    expect(returnReason(withInfo(assignedOutIssue("returned"), { reason: "我写的" }))).toBeNull();
    expect(returnReason(issueRecord())).toBeNull();
  });
});

describe("historyActor", () => {
  const received = receivedIssue("accepted");

  it("我和 Agent 给文案 key", () => {
    expect(historyActor("self", received)).toEqual({ key: DETAIL_KEY.actorSelf });
    expect(historyActor("agent:thread-exec", undefined)).toEqual({ key: DETAIL_KEY.actorAgent });
  });

  it("同事按派任务映射取名字，认不出的不写", () => {
    expect(historyActor("colleague:alice", received)).toEqual({ name: "Alice" });
    expect(historyActor("colleague:bob", received)).toBeNull();
    expect(historyActor("colleague:alice", undefined)).toBeNull();
    expect(historyActor("colleague:alice", issueRecord())).toBeNull();
  });

  it("宿主和外部平台写的不写「谁」", () => {
    expect(historyActor("host", received)).toBeNull();
    expect(historyActor("external:feishu", received)).toBeNull();
  });
});
