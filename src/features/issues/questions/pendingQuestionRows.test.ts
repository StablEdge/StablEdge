import { describe, expect, it } from "vitest";
import type { ThreadQuestionPendingItem } from "../../../generated/commands";
import { makeQuestion } from "../../chat/master-slave/question/questionTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { buildRows, groupRows, viewCounts } from "../list/groupRows";
import { rowActionsOf } from "../list/rowActions";
import { rowAssigneeOf, rowHintOf } from "../list/rowColumns";
import { quickGroups, quickRowId } from "../quick/quickPanelLogic";
import { todoCount } from "../quick/todoCount";
import {
  dedupedIssueIds,
  issueOfQuestion,
  pendingQuestionExtra,
  questionRows,
  questionThreadTitle,
} from "./pendingQuestionRows";

const LABEL = "对话";
const EXEC = "thread-exec";

function pending(
  patch: Parameters<typeof makeQuestion>[0],
  titles: Partial<Pick<ThreadQuestionPendingItem, "master_title" | "source_thread_title">> = {},
): ThreadQuestionPendingItem {
  return {
    question: makeQuestion(patch),
    master_title: titles.master_title ?? null,
    source_thread_title: titles.source_thread_title ?? null,
  };
}

const WAITING = issueRecord({
  id: "iss-wait",
  title: "修登录",
  status: "awaiting_answer",
  question: "要不要备份",
});
const RUNNING_OTHER = issueRecord({ id: "iss-run", assigneeThreadId: "thread-other" });

/** 执行对话里提的问题（属于等回答的任务）。 */
const TASK_Q = pending(
  { id: "q-task", master_thread_id: "m1", source_thread_id: EXEC, created_at_ms: 300 },
  { master_title: "主对话一", source_thread_title: "执行" },
);
/** 普通对话里的问题（不属于任务）。 */
const LOOSE_Q = pending(
  { id: "q-loose", master_thread_id: "m2", source_thread_id: "m2", created_at_ms: 100 },
  { master_title: "周报", source_thread_title: "周报" },
);
/** 同一执行对话里的第二个问题。 */
const TASK_Q2 = pending({
  id: "q-task-2",
  master_thread_id: "m1",
  source_thread_id: EXEC,
  created_at_ms: 200,
});

describe("问题行构造", () => {
  it("按执行对话认任务；任务结束了不认；不属于任务时标题写「对话 · 对话名」", () => {
    expect(issueOfQuestion(TASK_Q, [RUNNING_OTHER, WAITING])?.id).toBe("iss-wait");
    expect(issueOfQuestion(LOOSE_Q, [WAITING])).toBeNull();
    const ended = issueRecord({ id: "e", status: "ended", phase: "ended" });
    expect(issueOfQuestion(TASK_Q, [ended])).toBeNull();
    expect(questionThreadTitle(LOOSE_Q, LABEL)).toBe("对话 · 周报");
    expect(questionThreadTitle(pending({}), LABEL)).toBe("对话");
  });

  it("等得最久的在最上面；属于任务的用任务名", () => {
    const rows = questionRows([TASK_Q, LOOSE_Q, TASK_Q2], [WAITING], LABEL);
    expect(rows.map((row) => row.id)).toEqual(["q-loose", "q-task-2", "q-task"]);
    expect(rows.map((row) => row.title)).toEqual(["对话 · 周报", "修登录", "修登录"]);
    expect(rows.every((row) => row.groupKey === "answer")).toBe(true);
  });

  it("行内只给「去回答」，负责列写提问的对话，提示写问题", () => {
    const [row] = questionRows([LOOSE_Q], [], LABEL);
    expect(row && rowActionsOf(row)).toEqual(["answer"]);
    expect(row && rowAssigneeOf(row)).toEqual({ kind: "thread", threadId: "m2" });
    expect(row && rowHintOf(row)).toEqual({ text: "要不要备份" });
  });
});

describe("去重与计数", () => {
  it("等回答的任务有待答问题时只留问题行，同一任务多个问题只减一次", () => {
    expect([...dedupedIssueIds([TASK_Q, TASK_Q2, LOOSE_Q], [WAITING])]).toEqual(["iss-wait"]);
    // 收件箱已经数过这条任务：3 个问题 − 1 条被替代的任务 = 额外 2。
    expect(pendingQuestionExtra([TASK_Q, TASK_Q2, LOOSE_Q], [WAITING])).toBe(2);
    expect(todoCount(0, 1, pendingQuestionExtra([TASK_Q, TASK_Q2, LOOSE_Q], [WAITING]))).toBe(3);
    expect(pendingQuestionExtra([], [WAITING])).toBe(0);
  });

  it("任务没在等回答（如运行中）时不去重，任务行与问题行都在", () => {
    const running = issueRecord({ id: "iss-r", status: "running" });
    expect(dedupedIssueIds([TASK_Q], [running]).size).toBe(0);
    expect(pendingQuestionExtra([TASK_Q], [running])).toBe(1);
  });

  it("列表：问题行进「等你回答」组、被替代的任务不再列；总览件数与角标一致", () => {
    const issues = [WAITING, RUNNING_OTHER];
    const questions = questionRows([TASK_Q, LOOSE_Q], issues, LABEL);
    const rows = buildRows([], issues, questions);
    expect(rows.some((row) => row.kind === "issue" && row.id === "iss-wait")).toBe(false);
    const answer = groupRows(rows, "overview").find((group) => group.key === "answer");
    expect(answer?.rows.map((row) => row.id)).toEqual(["q-loose", "q-task"]);
    expect(answer?.count).toBe(2);
    // 宿主收件箱 = 1（那条等回答的任务）；角标 = 1 + (2 − 1) = 2 = 总览件数。
    const badge = todoCount(0, 1, pendingQuestionExtra([TASK_Q, LOOSE_Q], issues));
    expect(viewCounts(rows, 0).overview).toBe(badge);
    expect(viewCounts(rows, 0).sent).toBe(1);
  });

  it("快捷面板：问题行排在「等你回答」最前，被替代的任务不再出现", () => {
    const stuck = issueRecord({ id: "iss-stuck", status: "stuck", assigneeThreadId: "t-s" });
    const issues = [WAITING, stuck];
    const groups = quickGroups([], issues, 3, questionRows([TASK_Q, LOOSE_Q], issues, LABEL));
    const answer = groups.find((group) => group.id === "answer");
    expect(answer?.total).toBe(3);
    expect(answer?.rows.map(quickRowId)).toEqual(["q-loose", "q-task", "iss-stuck"]);
  });
});
