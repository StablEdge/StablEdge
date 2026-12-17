/**
 * 看板「每一列能不能拖」的前端对照表：`[来源列, 目标列, 卡片（负责人 / 状态）] → 期望`。
 * 只核对前端这一半（`moveVerdict` / `isDraggable` 怎么读 `moveRules.MOVE_RULES`）；
 * 宿主那一半（命令之后状态怎么迁移）归桌面。
 *
 * 期望：
 * - `move`：直接移，调现有命令（`close` / `resume`）。
 * - `picker`：不调命令，在卡片上弹选人框（`assign`）。
 * - `self`：本人「开始做 / 停下」（`selfStart` / `selfStop`，Q322）。
 * - `received`：同事派给我的任务「开始做 / 撤回开始」（`receivedStart` / `receivedStop`）。
 * - `refuse`：拿得起来，但这一列不能放，落点给出原因。
 * - `locked`：卡片拿不起来（批准 / 回答等「要我处理」的卡片、待接入、问题行），往哪拖都拒绝。
 */
import { describe, expect, it } from "vitest";
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { issueRecord } from "../issueTestFixtures";
import { intakeRow, issueRow, type IssueListRow } from "../list/groupRows";
import type { IssueListQuestionRow } from "../questions/pendingQuestionRows";
import { columnOfRow, findMoveRule, isDraggable, moveOwnerOf, moveVerdict } from "./boardLogic";
import { BOARD_COLUMNS, type BoardColumnKey } from "./constants";
import { MOVE_RULES } from "./moveRules";

const SELF_TODO = issueRecord({
  id: "self-todo",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "idle",
  activity: "idle",
});
const AGENT_TODO = issueRecord({ id: "agent-todo", status: "idle", activity: "idle" });
const COLLEAGUE_TODO = {
  ...issueRecord({ id: "col-todo", status: "idle", activity: "idle", assigneeThreadId: null }),
  assigneeKind: "colleague",
} as unknown as IssueRecord;
const SELF_DOING = issueRecord({
  id: "self-doing",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "queued",
});
const AGENT_DOING = issueRecord({ id: "agent-doing", status: "running" });
/** 本人点过「开始做」：宿主派生为进行中。 */
const SELF_STARTED = issueRecord({
  id: "self-started",
  assigneeKind: "self",
  assigneeThreadId: null,
  status: "running",
  activity: "idle",
  selfStartedAt: 7,
});
/** 本人负责但带着执行会话（宿主会拒 `ISSUE_NOT_SELF_OWNED`）：未开始里拖不进进行中。 */
const SELF_TODO_THREAD = issueRecord({
  id: "self-todo-thread",
  assigneeKind: "self",
  assigneeThreadId: "t-1",
  status: "idle",
  activity: "idle",
});
/** 同事派给我的任务（本机角色 assignee）：宿主派生状态一直是 idle，归哪列看派任务状态与开始时间。 */
function received(
  id: string,
  taskStatus: string,
  startedAt: number | null,
  overrides: Partial<IssueRecord> = {},
): IssueRecord {
  return {
    ...issueRecord({
      id,
      assigneeKind: "self",
      assigneeThreadId: null,
      status: "idle",
      activity: "idle",
      ...overrides,
    }),
    colleague: {
      shareUuid: `share-${id}`,
      requestId: `req-${id}`,
      role: "assignee",
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status: taskStatus,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      startedAt,
    },
  } as IssueRecord;
}
const RECEIVED_TODO = received("rcv-todo", "accepted", null);
const RECEIVED_STARTED = received("rcv-started", "accepted", 9);
const RECEIVED_SUBMITTED = received("rcv-submitted", "submitted", null);
/** 对方已取消、本机任务还开着：派任务状态不能开始。 */
const RECEIVED_CANCELLED = received("rcv-cancelled", "cancelled", null);
/** 同事派给我、我又交给 Agent 的：按 Agent 负责的任务算。 */
const RECEIVED_AGENT_TODO = received("rcv-agent", "accepted", null, {
  assigneeKind: "agent",
  assigneeThreadId: "t-9",
});
const ANSWER = issueRecord({ id: "answer", status: "awaiting_answer", question: "哪个？" });
const APPROVE = issueRecord({
  id: "approve",
  status: "awaiting_review",
  escalationTier: "push_pr",
});
const REVIEW = issueRecord({ id: "review", status: "awaiting_review" });
const FAILED = issueRecord({ id: "failed", status: "delivery_failed" });
const DONE = issueRecord({ id: "done", status: "ended", phase: "ended", endedAt: 5 });
const STOPPED = issueRecord({
  id: "stopped",
  status: "ended",
  phase: "ended",
  stopped: true,
  endedAt: 4,
});
const INTAKE = intakeRow({
  id: "intake",
  source: "github",
  state: "pending",
  title: "外部请求",
  createdAt: 1,
  updatedAt: 1,
} as unknown as IntakeItem);
/** 「等你回答」里的待答问题行（不是任务卡片）。 */
const QUESTION = {
  kind: "question",
  id: "question",
  title: "对话 · 问题",
  source: "",
  groupKey: "answer",
  priority: 0,
  dueAt: null,
  createdAt: 1,
  updatedAt: 1,
  sourceLink: null,
  item: {},
  issue: null,
  threadId: "t-1",
} as unknown as IssueListQuestionRow;

type Expect = "move" | "picker" | "self" | "received" | "refuse" | "locked";
type Card = [label: string, row: IssueListRow];

const card = (label: string, issue: IssueRecord): Card => [label, issueRow(issue)];

const C = {
  selfTodo: card("本人 / 未开始", SELF_TODO),
  agentTodo: card("Agent / 未开始", AGENT_TODO),
  colleagueTodo: card("同事 / 未开始", COLLEAGUE_TODO),
  selfDoing: card("本人 / 排队", SELF_DOING),
  selfStarted: card("本人 / 已开始做", SELF_STARTED),
  selfTodoThread: card("本人 / 带执行会话", SELF_TODO_THREAD),
  agentDoing: card("Agent / 在跑", AGENT_DOING),
  receivedTodo: card("同事派给我 / 刚接受", RECEIVED_TODO),
  receivedStarted: card("同事派给我 / 已开始做", RECEIVED_STARTED),
  receivedSubmitted: card("同事派给我 / 已交回", RECEIVED_SUBMITTED),
  receivedCancelled: card("同事派给我 / 对方已取消", RECEIVED_CANCELLED),
  receivedAgentTodo: card("同事派给我 / 已交给 Agent", RECEIVED_AGENT_TODO),
  answer: card("等你回答", ANSWER),
  approve: card("等你批准（越档）", APPROVE),
  review: card("待你验收", REVIEW),
  failed: card("没送到", FAILED),
  done: card("已完成", DONE),
  stopped: card("已停止", STOPPED),
  intake: ["待接入请求", INTAKE] as Card,
  question: ["待答问题行", QUESTION] as Card,
};

/**
 * 对照表全文：来源列由卡片决定（第一列只是读起来方便，下面会校验它与 `columnOfRow` 一致）。
 * `labelKey` 是落点上的说明（`issues.board.*`）。
 */
const TABLE: ReadonlyArray<
  [from: BoardColumnKey, to: BoardColumnKey, card: Card, expect: Expect, labelKey: string]
> = [
  // —— 未开始 ——
  // 本人 todo→doing：直接「开始做」（Q322 乙）；带执行会话的不放行。
  ["todo", "doing", C.selfTodo, "self", "drop.selfStart"],
  ["todo", "doing", C.selfTodoThread, "refuse", "drop.notAllowed"],
  ["todo", "doing", C.agentTodo, "picker", "drop.start"],
  ["todo", "doing", C.colleagueTodo, "picker", "drop.start"],
  // 同事派给我、我本人负责：直接「开始做」（派任务那套），不弹选人框；派任务状态不能开始的不放行。
  ["todo", "doing", C.receivedTodo, "received", "drop.selfStart"],
  ["todo", "doing", C.receivedCancelled, "refuse", "drop.notAllowed"],
  // 交给过 Agent 的按 Agent 任务算：弹选人框。
  ["todo", "doing", C.receivedAgentTodo, "picker", "drop.start"],
  ["todo", "done", C.selfTodo, "move", "drop.complete"],
  ["todo", "done", C.agentTodo, "refuse", "drop.notMine"],
  ["todo", "done", C.colleagueTodo, "refuse", "drop.notMine"],
  // Q-137：同事派给我、还在途的不能直接标完成（只关本机、对方不知道），提示去「交回」；
  // 对方已取消的照常能标完成；交给过 Agent 的按 Agent 任务算。
  ["todo", "done", C.receivedTodo, "refuse", "drop.handBack"],
  ["todo", "done", C.receivedCancelled, "move", "drop.complete"],
  ["todo", "done", C.receivedAgentTodo, "refuse", "drop.notMine"],
  ["todo", "needs", C.selfTodo, "refuse", "drop.needsTarget"],
  ["todo", "intake", C.selfTodo, "refuse", "drop.intakeTarget"],
  // —— 进行中 ——
  ["doing", "done", C.selfDoing, "move", "drop.complete"],
  ["doing", "done", C.agentDoing, "refuse", "drop.waitDelivery"],
  // Q-137：处理中、已交回等验收的同事任务同样不能拖到已完成。
  ["doing", "done", C.receivedStarted, "refuse", "drop.handBack"],
  ["doing", "done", C.receivedSubmitted, "refuse", "drop.handBack"],
  // 停下：本人点过「开始做」的放行（Q322 乙）；本人没开始的、Agent / 同事的仍不放行。
  ["doing", "todo", C.selfStarted, "self", "drop.selfStop"],
  ["doing", "todo", C.agentDoing, "refuse", "drop.stopUnavailable"],
  ["doing", "todo", C.selfDoing, "refuse", "drop.stopUnavailable"],
  // 同事派给我、点过「开始做」的：拖回未开始 = 撤回开始；已交回等验收的不能拖回。
  ["doing", "todo", C.receivedStarted, "received", "drop.selfStop"],
  ["doing", "todo", C.receivedSubmitted, "refuse", "drop.stopUnavailable"],
  ["doing", "needs", C.agentDoing, "refuse", "drop.needsTarget"],
  ["doing", "intake", C.agentDoing, "refuse", "drop.intakeTarget"],
  // —— 已完成 ——
  ["done", "todo", C.done, "move", "drop.resume"],
  ["done", "todo", C.stopped, "refuse", "drop.cannotResume"],
  ["done", "doing", C.done, "refuse", "drop.doneOnlyTodo"],
  ["done", "needs", C.done, "refuse", "drop.needsTarget"],
  ["done", "intake", C.done, "refuse", "drop.intakeTarget"],
  // —— 要我处理：批准、回答类卡片不让拖（设计稿已定），往哪拖都拒绝 ——
  ["needs", "todo", C.approve, "locked", "drop.needsLocked"],
  ["needs", "doing", C.approve, "locked", "drop.needsLocked"],
  ["needs", "done", C.approve, "locked", "drop.needsLocked"],
  ["needs", "todo", C.answer, "locked", "drop.needsLocked"],
  ["needs", "doing", C.answer, "locked", "drop.needsLocked"],
  ["needs", "done", C.answer, "locked", "drop.needsLocked"],
  ["needs", "done", C.review, "locked", "drop.needsLocked"],
  ["needs", "todo", C.failed, "locked", "drop.needsLocked"],
  ["needs", "doing", C.question, "locked", "drop.needsLocked"],
  // —— 待接入：只能点「接入 / 拒绝」 ——
  ["intake", "todo", C.intake, "locked", "drop.intakeLocked"],
  ["intake", "doing", C.intake, "locked", "drop.intakeLocked"],
  ["intake", "done", C.intake, "locked", "drop.intakeLocked"],
];

const COMMAND_OF: Partial<Record<Expect, string[]>> = {
  move: ["close", "resume"],
  picker: ["assign"],
  self: ["selfStart", "selfStop"],
  received: ["receivedStart", "receivedStop"],
};
const ALLOWED: readonly Expect[] = ["move", "picker", "self", "received"];

describe("看板每列可拖规则对照表（前端）", () => {
  it.each(TABLE)("%s → %s · %s：%s（%s）", (from, to, [, row], expected, labelKey) => {
    expect(columnOfRow(row)).toBe(from);
    expect(isDraggable(row)).toBe(expected !== "locked");
    const verdict = moveVerdict(row, to);
    expect(verdict).not.toBeNull();
    expect(verdict!.labelKey).toBe(labelKey);
    if (ALLOWED.includes(expected)) {
      expect(verdict).toMatchObject({ ok: true });
      expect(COMMAND_OF[expected]).toContain((verdict as { command: string }).command);
    } else {
      expect(verdict).toMatchObject({ ok: false });
    }
  });

  it("同一列内不提示", () => {
    for (const [, row] of Object.values(C)) {
      expect(moveVerdict(row, columnOfRow(row))).toBeNull();
    }
  });

  it("可拖的三列（未开始 / 进行中 / 已完成）到其余每一列都在表里", () => {
    for (const from of ["todo", "doing", "done"] as const) {
      for (const to of BOARD_COLUMNS.filter((key) => key !== from)) {
        expect(
          TABLE.some(([f, t]) => f === from && t === to),
          `${from} → ${to}`,
        ).toBe(true);
      }
    }
  });

  it("规则表 MOVE_RULES 的每一行都至少被对照表命中一次", () => {
    const hit = new Set(
      TABLE.flatMap(([from, to, [, row]]) =>
        row.kind === "issue" ? [findMoveRule(from, to, row.issue)] : [],
      ).filter(Boolean),
    );
    for (const rule of MOVE_RULES) {
      expect(hit.has(rule), `${rule.from}→${rule.to}${rule.owner ? `(${rule.owner})` : ""}`).toBe(
        true,
      );
    }
  });

  // todo→doing 与 doing→todo 都按负责人拆成三行、互不重叠：本人一行走 Q322 乙的开始做 / 停下，
  // 同事派给我的一行走派任务那套开始做 / 撤回开始。
  it("todo→doing、doing→todo 按负责人分三行，本人与同事派来的各走各的开始做 / 停下", () => {
    const starts = MOVE_RULES.filter((rule) => rule.from === "todo" && rule.to === "doing");
    expect(starts.map((rule) => rule.owner).sort()).toEqual(["others", "received", "self"]);
    expect(starts.find((rule) => rule.owner === "received")).toMatchObject({
      command: "receivedStart",
      enabled: true,
      okKey: "drop.selfStart",
    });
    expect(starts.find((rule) => rule.owner === "self")).toMatchObject({
      command: "selfStart",
      enabled: true,
      okKey: "drop.selfStart",
    });
    const othersStart = starts.find((rule) => rule.owner === "others")!;
    expect(othersStart).toMatchObject({ command: "assign", enabled: true, okKey: "drop.start" });
    expect(othersStart.needsHostCommand).toBeUndefined();
    expect(othersStart.allows).toBeUndefined();
    expect(findMoveRule("todo", "doing", SELF_TODO)?.owner).toBe("self");
    expect(findMoveRule("todo", "doing", AGENT_TODO)?.owner).toBe("others");
    expect(findMoveRule("todo", "doing", COLLEAGUE_TODO)?.owner).toBe("others");

    expect(findMoveRule("todo", "doing", RECEIVED_TODO)?.owner).toBe("received");
    expect(findMoveRule("todo", "doing", RECEIVED_AGENT_TODO)?.owner).toBe("others");

    const stops = MOVE_RULES.filter((rule) => rule.from === "doing" && rule.to === "todo");
    expect(stops.map((rule) => rule.owner).sort()).toEqual(["others", "received", "self"]);
    expect(stops.find((rule) => rule.owner === "received")).toMatchObject({
      command: "receivedStop",
      enabled: true,
      okKey: "drop.selfStop",
    });
    expect(stops.find((rule) => rule.owner === "self")).toMatchObject({
      command: "selfStop",
      enabled: true,
      okKey: "drop.selfStop",
    });
    expect(stops.find((rule) => rule.owner === "others")).toMatchObject({
      command: "stop",
      enabled: false,
      needsHostCommand: true,
    });
  });

  it("负责人三类互不重叠：本人 / 同事派给我且我本人负责 / Agent 或同事负责", () => {
    expect(moveOwnerOf(SELF_TODO)).toBe("self");
    expect(moveOwnerOf(RECEIVED_TODO)).toBe("received");
    expect(moveOwnerOf(RECEIVED_AGENT_TODO)).toBe("others");
    expect(moveOwnerOf(AGENT_TODO)).toBe("others");
    expect(moveOwnerOf(COLLEAGUE_TODO)).toBe("others");
  });
});
