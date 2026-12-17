import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { TeamTask } from "../../generated/commands";
import { BOARD_COLUMN, MEMBER_STATE } from "./constants";
import { OfficeFloor } from "./OfficeFloor";
import { columnOf, isUnfinished, taskGlance } from "./officeTasks";
import { testRole, testTeam } from "./teamTestHost";
import type { TeamConversation } from "./types";

const LEAD = testRole("lead", "组长");
const WRITER = testRole("writer", "文案");
const ROLES = new Map([LEAD, WRITER].map((role) => [role.id, role]));
const TEAM = testTeam("t1", LEAD.id, [WRITER.id]);
const CONVERSATION: TeamConversation = {
  id: "office-1",
  teamId: TEAM.id,
  title: "海报",
  updatedAt: "10:00",
  members: [{ roleId: WRITER.id, state: MEMBER_STATE.IDLE, queue: [] }],
  messages: [],
};

function task(id: string, patch: Partial<TeamTask>): TeamTask {
  return {
    id,
    threadId: CONVERSATION.id,
    memberId: WRITER.id,
    title: `卡片${id}`,
    detail: "写三版文案",
    status: "running",
    ticked: false,
    result: "",
    files: [],
    rejectReason: "",
    progress: [{ at: 0, kind: "start", text: "" }],
    attempt: 1,
    workerId: "w1",
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const TASKS = [
  task("1", {
    status: "running",
    attempt: 2,
    rejectReason: "太长",
    progress: [
      { at: 0, kind: "start", text: "" },
      { at: 1, kind: "submit", text: "初稿" },
      { at: 2, kind: "reject", text: "太长" },
      { at: 3, kind: "steer", text: "控制在 20 字" },
      { at: 4, kind: "tool", text: "text_file write a.md" },
    ],
    result: "初稿",
    files: ["a.md"],
    ticked: true,
  }),
  task("2", { status: "review", ticked: true }),
  task("3", { status: "accepted" }),
];

function renderFloor(
  streaming: boolean,
  tasks: TeamTask[] | null = TASKS,
  rounds?: Array<{ id: string; at: number; title: string }>,
) {
  return render(
    <OfficeFloor
      conversation={CONVERSATION}
      team={TEAM}
      roleById={ROLES}
      onOpenMember={() => undefined}
      tasks={tasks ?? undefined}
      rounds={rounds}
      streaming={streaming}
    />,
  );
}

describe("办公室看板", () => {
  it("卡片按状态分进三栏，这一轮结束后没验收的标未收尾", () => {
    expect(["todo", "running", "rejected", "interrupted"].map((s) => columnOf(s as never))).toEqual(
      Array(4).fill(BOARD_COLUMN.TODO),
    );
    expect(columnOf("review")).toBe(BOARD_COLUMN.REVIEW);
    expect(isUnfinished(TASKS[1], true)).toBe(false);
    expect(isUnfinished(TASKS[1], false)).toBe(true);
    expect(isUnfinished(TASKS[2], false)).toBe(false);
    expect(taskGlance(TASKS[0])).toEqual({ doing: "text_file write a.md", steer: "控制在 20 字" });
    expect(taskGlance({ ...TASKS[0], status: "review" }).doing).toBe("");

    renderFloor(false);
    expect(screen.getByRole("group", { name: "agentTeam.office.scene" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.office.viewBoard" }));
    expect(screen.queryByRole("group", { name: "agentTeam.office.scene" })).toBeNull();
    expect(screen.getByText("agentTeam.board.unfinishedBanner")).toBeInTheDocument();
    expect(screen.getAllByText("agentTeam.task.unfinished")).toHaveLength(2);
    for (const title of ["卡片1", "卡片2", "卡片3"])
      expect(screen.getByText(title)).toBeInTheDocument();
  });

  it("还在跑时不标未收尾；示例对话没有看板切换", () => {
    const { unmount } = renderFloor(true);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.office.viewBoard" }));
    expect(screen.queryByText("agentTeam.board.unfinishedBanner")).toBeNull();
    unmount();
    renderFloor(false, null);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("点开卡片看任务、时间线、最近一次交付与验收意见", () => {
    renderFloor(true);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.office.viewBoard" }));
    fireEvent.click(screen.getByRole("button", { name: /卡片1/ }));
    const drawer = within(screen.getByRole("complementary", { name: "卡片1" }));
    expect(drawer.getByText("写三版文案")).toBeInTheDocument();
    expect(drawer.getAllByRole("listitem")).toHaveLength(5);
    expect(drawer.getByText("text_file write a.md")).toBeInTheDocument();
    expect(drawer.getByText("a.md")).toBeInTheDocument();
    expect(drawer.getByText("太长")).toBeInTheDocument();
    fireEvent.click(drawer.getByRole("button", { name: "agentTeam.task.close" }));
    expect(screen.queryByRole("complementary", { name: "卡片1" })).toBeNull();
  });

  it("点墙上的看板打开看板页；历史页签按轮列出更早的卡片", () => {
    const rounds = [
      { id: "r1", at: 0, title: "第一问" },
      { id: "r2", at: 10, title: "第二问" },
    ];
    const tasks = [
      task("old", { createdAt: 1, status: "accepted", title: "旧卡" }),
      task("now", { createdAt: 11, status: "running", title: "新卡" }),
    ];
    renderFloor(true, tasks, rounds);
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.board.wallOpen" }));
    expect(screen.queryByRole("group", { name: "agentTeam.office.scene" })).toBeNull();
    expect(screen.getByText("新卡")).toBeInTheDocument();
    expect(screen.queryByText("旧卡")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.board.tabHistory" }));
    expect(screen.getByText("第一问")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /第一问/ }));
    expect(screen.getByText("旧卡")).toBeInTheDocument();
  });
});
