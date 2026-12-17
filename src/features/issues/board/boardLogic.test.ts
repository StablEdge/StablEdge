import { describe, expect, it } from "vitest";
import type { IntakeItem } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { issueRecord } from "../issueTestFixtures";
import { buildRows, groupRows, issueRow, intakeRow } from "../list/groupRows";
import {
  MOVE_RULES,
  adjacentColumn,
  boardColumns,
  boardOrder,
  isDraggable,
  keyboardTarget,
  moveVerdict,
  sameOwnerNotice,
  VIEW_COLUMNS,
} from "./boardLogic";

const SELF_TODO = issueRecord({
  id: "todo-self",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "idle",
  activity: "idle",
});
const AGENT_TODO = issueRecord({ id: "todo-agent", status: "idle", activity: "idle" });
const RUNNING = issueRecord({ id: "run", status: "running" });
const SELF_RUNNING = issueRecord({
  id: "run-self",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "queued",
});
const ANSWER = issueRecord({ id: "ask", status: "awaiting_answer", question: "哪个？" });
const REVIEW = issueRecord({ id: "rev", status: "awaiting_review", priority: 3 });
const FAILED = issueRecord({ id: "fail", status: "delivery_failed" });
const DONE = issueRecord({ id: "done", status: "ended", phase: "ended", endedAt: 5 });
const STOPPED = issueRecord({
  id: "stopped",
  status: "ended",
  phase: "ended",
  stopped: true,
  endedAt: 4,
});
const INTAKE = {
  id: "in-1",
  source: "github",
  state: "pending",
  title: "外部请求",
  createdAt: 1,
  updatedAt: 1,
} as unknown as IntakeItem;

const ALL = [SELF_TODO, AGENT_TODO, RUNNING, SELF_RUNNING, ANSWER, REVIEW, FAILED, DONE, STOPPED];

function overview() {
  const rows = buildRows([INTAKE], ALL);
  return boardColumns(groupRows(rows, "overview"), "overview", groupRows(rows, "done")[0]!);
}

describe("boardColumns", () => {
  it("maps list groups onto five columns and orders the needs-me sections", () => {
    const columns = overview();
    expect(columns.map((column) => column.key)).toEqual(VIEW_COLUMNS.overview);
    const byKey = Object.fromEntries(columns.map((column) => [column.key, column]));
    expect(byKey.intake!.count).toBe(1);
    expect(byKey.todo!.sections[0]!.rows.map((row) => row.id).sort()).toEqual([
      "todo-agent",
      "todo-self",
    ]);
    expect(byKey.doing!.sections[0]!.rows.map((row) => row.id).sort()).toEqual(["run", "run-self"]);
    // 原断言：小节里还有「被拒绝」（failed 与 check 之间）。用户 11-19 定被拒绝退回的并进「待接受」列，
    // 这一列不再有那个小节（见 list/declinedBackRows.test.ts）。
    expect(byKey.needs!.sections.map((section) => section.key)).toEqual([
      "answer",
      "approve",
      "failed",
      "check",
      "review",
    ]);
    expect(byKey.needs!.count).toBe(3);
    expect(byKey.done!.count).toBe(2);
  });

  it("drops intake for sent and keeps a single column for done", () => {
    const rows = buildRows([INTAKE], ALL);
    const sent = boardColumns(groupRows(rows, "sent"), "sent", null);
    expect(sent.map((column) => column.key)).toEqual(["todo", "doing", "needs", "done"]);
    const done = boardColumns(groupRows(rows, "done"), "done", groupRows(rows, "done")[0]!);
    expect(done.map((column) => column.key)).toEqual(["done"]);
    expect(done[0]!.count).toBe(2);
  });

  it("orders detail stepping left to right, top to bottom, skipping intake", () => {
    const order = boardOrder(overview());
    expect(order).not.toContain("in-1");
    expect(order.indexOf("todo-self")).toBeLessThan(order.indexOf("run"));
    expect(order.indexOf("run")).toBeLessThan(order.indexOf("ask"));
    expect(order.indexOf("ask")).toBeLessThan(order.indexOf("fail"));
    expect(order.indexOf("fail")).toBeLessThan(order.indexOf("rev"));
    expect(order.indexOf("rev")).toBeLessThan(order.indexOf("done"));
  });
});

describe("moveVerdict", () => {
  it("completes my own open tasks and nobody else's", () => {
    expect(moveVerdict(issueRow(SELF_TODO), "done")).toMatchObject({ ok: true, command: "close" });
    expect(moveVerdict(issueRow(SELF_RUNNING), "done")).toMatchObject({ ok: true });
    expect(moveVerdict(issueRow(AGENT_TODO), "done")).toMatchObject({ ok: false });
    expect(moveVerdict(issueRow(RUNNING), "done")).toMatchObject({
      ok: false,
      labelKey: "drop.waitDelivery",
    });
  });

  it("resumes ended tasks back to todo unless they were stopped", () => {
    expect(moveVerdict(issueRow(DONE), "todo")).toMatchObject({ ok: true, command: "resume" });
    expect(moveVerdict(issueRow(STOPPED), "todo")).toMatchObject({ ok: false });
    expect(moveVerdict(issueRow(DONE), "doing")).toMatchObject({ ok: false });
  });

  it("lets todo → doing open the picker for others and self-start my own task", () => {
    expect(moveVerdict(issueRow(AGENT_TODO), "doing")).toEqual({
      ok: true,
      command: "assign",
      labelKey: "drop.start",
    });
    expect(moveVerdict(issueRow(SELF_TODO), "doing")).toEqual({
      ok: true,
      command: "selfStart",
      labelKey: "drop.selfStart",
    });
    const start = MOVE_RULES.find(
      (rule) => rule.from === "todo" && rule.to === "doing" && rule.owner === "others",
    )!;
    expect(start).toMatchObject({ command: "assign", enabled: true });
    expect(start.needsHostCommand).toBeUndefined();
  });

  it("stops my self-started task back to todo; others' stop slot stays closed", () => {
    expect(moveVerdict(issueRow(RUNNING), "todo")).toEqual({
      ok: false,
      labelKey: "drop.stopUnavailable",
    });
    const stop = MOVE_RULES.find((rule) => rule.command === "stop")!;
    expect(stop).toMatchObject({
      from: "doing",
      to: "todo",
      owner: "others",
      enabled: false,
      needsHostCommand: true,
    });
    const selfStarted = issueRow({ ...SELF_RUNNING, status: "running", selfStartedAt: 7 });
    expect(moveVerdict(selfStarted, "todo")).toEqual({
      ok: true,
      command: "selfStop",
      labelKey: "drop.selfStop",
    });
    // 本人任务在进行中但没记开始时间（比如排队）：不放行。
    expect(moveVerdict(issueRow(SELF_RUNNING), "todo")).toEqual({
      ok: false,
      labelKey: "drop.stopUnavailable",
    });
  });

  it("never moves into or out of needs-me and intake", () => {
    expect(moveVerdict(issueRow(SELF_TODO), "needs")).toMatchObject({ ok: false });
    expect(moveVerdict(issueRow(SELF_TODO), "intake")).toMatchObject({ ok: false });
    expect(moveVerdict(issueRow(REVIEW), "done")).toMatchObject({ ok: false });
    expect(moveVerdict(intakeRow(INTAKE), "todo")).toMatchObject({ ok: false });
    expect(moveVerdict(issueRow(SELF_TODO), "todo")).toBeNull();
    expect(isDraggable(issueRow(REVIEW))).toBe(false);
    expect(isDraggable(intakeRow(INTAKE))).toBe(false);
    expect(isDraggable(issueRow(SELF_TODO))).toBe(true);
    expect(isDraggable(issueRow(DONE))).toBe(true);
  });
});

describe("sameOwnerNotice", () => {
  const pick = (over: Partial<AssigneeValue>): AssigneeValue => ({
    assignee: "self",
    assigneeThread: "",
    reviewer: "human",
    reviewerThread: "",
    ...over,
  });
  const colleagueTodo = (status: string, role = "assigner") =>
    ({
      ...issueRecord({ id: "col", status: "idle", activity: "idle", assigneeThreadId: null }),
      assigneeKind: "colleague",
      colleague: {
        shareUuid: "s-1",
        role,
        status,
        assigneeUserUuid: "u-2",
        assigneeDisplay: "Bob",
      },
    }) as unknown as ReturnType<typeof issueRecord>;
  const COLLEAGUE_TODO = colleagueTodo("pending");
  const BOB = { userUuid: "u-2", display: "Bob" };

  it("lets the same colleague through once the task reached a terminal state (host re-dispatches)", () => {
    for (const status of ["gone", "declined", "cancelled", "approved"]) {
      expect(sameOwnerNotice(colleagueTodo(status), pick({ colleague: BOB }))).toBeNull();
    }
    expect(sameOwnerNotice(colleagueTodo("accepted"), pick({ colleague: BOB }))).toBe(
      "notice.alreadyColleague",
    );
    // 别人派给我的（我是接收方）不归这里管。
    expect(
      sameOwnerNotice(colleagueTodo("pending", "assignee"), pick({ colleague: BOB })),
    ).toBeNull();
  });

  it("stops self → self and the same colleague, which would not start the task", () => {
    expect(sameOwnerNotice(SELF_TODO, pick({}))).toBe("notice.alreadySelf");
    expect(
      sameOwnerNotice(COLLEAGUE_TODO, pick({ colleague: { userUuid: "u-2", display: "Bob" } })),
    ).toBe("notice.alreadyColleague");
  });

  it("lets real changes and the same agent thread through (host re-delivers)", () => {
    const sameThread = pick({ assignee: "existingThread", assigneeThread: "thread-exec" });
    expect(sameOwnerNotice(AGENT_TODO, sameThread)).toBeNull();
    expect(sameOwnerNotice(SELF_TODO, pick({ assignee: "newThread" }))).toBeNull();
    expect(sameOwnerNotice(AGENT_TODO, pick({}))).toBeNull();
    expect(
      sameOwnerNotice(COLLEAGUE_TODO, pick({ colleague: { userUuid: "u-3", display: "Amy" } })),
    ).toBeNull();
    expect(sameOwnerNotice(COLLEAGUE_TODO, pick({}))).toBeNull();
    expect(
      sameOwnerNotice(SELF_TODO, pick({ colleague: { userUuid: "u-2", display: "Bob" } })),
    ).toBeNull();
  });
});

describe("adjacentColumn", () => {
  it("steps within the visible columns", () => {
    expect(adjacentColumn(VIEW_COLUMNS.overview, "todo", -1)).toBe("intake");
    expect(adjacentColumn(VIEW_COLUMNS.overview, "done", 1)).toBeNull();
    expect(adjacentColumn(VIEW_COLUMNS.sent, "todo", -1)).toBeNull();
  });

  it("skips columns the card can't enter, else reports the adjacent one", () => {
    expect(keyboardTarget(issueRow(DONE), VIEW_COLUMNS.overview, -1)).toBe("todo");
    expect(keyboardTarget(issueRow(RUNNING), VIEW_COLUMNS.overview, -1)).toBe("todo");
    expect(keyboardTarget(issueRow(AGENT_TODO), VIEW_COLUMNS.overview, 1)).toBe("doing");
    // 未开始 → 进行中现在放行（打开派单），Alt+→ 与拖动一样先到进行中。
    expect(keyboardTarget(issueRow(SELF_TODO), VIEW_COLUMNS.overview, 1)).toBe("doing");
    expect(keyboardTarget(issueRow(DONE), VIEW_COLUMNS.overview, 1)).toBeNull();
  });
});
