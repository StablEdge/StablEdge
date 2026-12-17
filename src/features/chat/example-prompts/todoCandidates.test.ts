import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import type { PendingOffer } from "../../issues/colleague/pendingOffers";
import { assignedOutIssue } from "../../issues/colleague/receivedTestFixtures";
import {
  agentIntakeItem,
  intakeItem,
  quietIntakeItem,
} from "../../issues/intake/intakeTestFixtures";
import { issueRecord } from "../../issues/issueTestFixtures";
import {
  intakeAcceptMode,
  keepHeldTodos,
  todoCandidatesOf,
  todoCardId,
  todoTitle,
  type TodoCandidate,
} from "./todoCandidates";

const offer = (shareUuid: string, title = "看一下发布清单"): PendingOffer => ({
  shareUuid,
  title,
  assignerUuid: "u-1",
  assignerName: "张三",
  createdAt: 1,
});

/** 派给同事被拒，宿主已把负责人改回我自己、回到空闲。 */
function declinedBack(id: string): IssueRecord {
  const base = assignedOutIssue("declined");
  return { ...base, id, assigneeKind: "self" };
}

const ids = (todos: readonly TodoCandidate[]) => todos.map((todo) => todo.id);

describe("待办卡候选", () => {
  it("只列三类，顺序是同事派来 → 待接入 → 被拒回来的", () => {
    const todos = todoCandidatesOf({
      offers: [offer("s-1")],
      intake: [intakeItem({ id: "in-1" }), intakeItem({ id: "in-2", state: "accepted" })],
      issues: [declinedBack("d-1"), issueRecord({ id: "r-1", status: "awaiting_review" })],
    });

    expect(ids(todos)).toEqual([
      todoCardId("offer", "s-1"),
      todoCardId("intake", "in-1"),
      todoCardId("declined", "d-1"),
    ]);
  });

  it("折叠不提醒的外部单不上卡片", () => {
    const todos = todoCandidatesOf({ offers: [], intake: [quietIntakeItem()], issues: [] });

    expect(todos).toEqual([]);
  });

  it("接收方式：Agent 建议和被拒回来的一键交出，外部来源先确认，宿主不许交的只能去看看", () => {
    expect(intakeAcceptMode(agentIntakeItem())).toBe("direct");
    expect(intakeAcceptMode(intakeItem({ handoffAllowed: true }))).toBe("confirm");
    expect(intakeAcceptMode(intakeItem({ handoffAllowed: false }))).toBe("view");

    const [fromColleague, , declined] = todoCandidatesOf({
      offers: [offer("s-1")],
      intake: [intakeItem()],
      issues: [declinedBack("d-1")],
    });
    expect(fromColleague?.accept).toBe("confirm");
    expect(declined?.accept).toBe("direct");
  });

  it("标题：同事派来的用任务标题，待接入优先用改过的标题", () => {
    const [fromColleague, fromIntake] = todoCandidatesOf({
      offers: [offer("s-1", "整理客户反馈")],
      intake: [intakeItem({ title: "修复登录页", suggestedTitle: "登录页修复" })],
      issues: [],
    });

    expect(fromColleague && todoTitle(fromColleague)).toBe("整理客户反馈");
    expect(fromIntake && todoTitle(fromIntake)).toBe("修复登录页");
  });
});

describe("正在接收、退场还没播完的待办先留着", () => {
  const [a, b, c] = todoCandidatesOf({
    offers: [offer("s-1"), offer("s-2"), offer("s-3")],
    intake: [],
    issues: [],
  }) as [TodoCandidate, TodoCandidate, TodoCandidate];

  it("数据里没了也按原位置插回去", () => {
    expect(ids(keepHeldTodos([a, c], [a, b, c], new Set([b.id])))).toEqual(ids([a, b, c]));
  });

  it("没被留着的照常消失，数据里还在的不重复", () => {
    expect(ids(keepHeldTodos([a, c], [a, b, c], new Set()))).toEqual(ids([a, c]));
    expect(ids(keepHeldTodos([a, b], [a, b], new Set([a.id])))).toEqual(ids([a, b]));
  });
});
