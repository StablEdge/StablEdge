import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../entities/chat/renderTypes";
import type { WorkerInfo } from "../../entities/chat/workerTypes";
import type { TaskProgress, TeamTask } from "../../generated/commands";
import { USER_SPEAKER } from "./constants";
import { consultsByWorker } from "./officeConsults";
import { workersByCard } from "./officeEvents";
import { officeMessages } from "./officeFeed";

const MEMBERS = [
  { id: "r-coder", name: "程序员" },
  { id: "r-review", name: "审查员" },
];
const TIME = (ms: number) => `t${ms}`;

const step = (kind: TaskProgress["kind"], text = "", peer?: string, at = 1): TaskProgress => ({
  at,
  kind,
  text,
  ...(peer ? { peer } : {}),
});

const card = (id: string, workerId: string, progress: TaskProgress[]) =>
  ({ id, workerId, progress }) as TeamTask;

const dispatch = (id: string, member: string, taskId: string, action = "assign") => ({
  toolCallId: id,
  toolName: "team_member",
  input: JSON.stringify({ action, member, task: "一起看" }),
  output: JSON.stringify({ ok: true, task_id: taskId }),
});

function worker(id: string, roleId: string, patch: Partial<WorkerInfo>): WorkerInfo {
  return { id, title: "任务", instanceId: `team:${roleId}`, status: "running", ...patch };
}

function turn(turnId: string, parts: RenderTurn["parts"], userText?: string): RenderTurn {
  const role = userText === undefined ? "assistant" : "user";
  return { turnId, role, createdAt: 0, endedAt: 0, userText, parts, toolCalls: [] };
}

describe("officeConsults", () => {
  it("@ 两个人时各自直接开工，问答画在提问人这次的发言之前", () => {
    const turns = [
      turn("u1", [], "@程序员 @审查员 一起看"),
      turn("a1", [
        {
          type: "tool_call",
          seqNo: 1,
          toolCalls: [dispatch("c1", "r-coder", "t1"), dispatch("c2", "r-review", "t2")],
        },
        {
          type: "worker_group",
          seqNo: 2,
          workerGroup: {
            allDone: false,
            workers: [
              worker("c1", "r-coder", { status: "done", answer: "改好了" }),
              worker("c2", "r-review", {}),
            ],
          },
        },
      ]),
    ];
    const tasks = [
      card("t1", "c1", [
        step("start"),
        step("tool", "text_file"),
        step("consult", "接口在哪？", "r-review", 5),
        step("consult_reply", "在 api/", "r-review", 6),
        step("consult", "还有吗？", "r-review"),
        step("consult_reply", "", "r-review"),
      ]),
      card("t2", "c2", [step("start"), step("consult", "改了哪些？", "r-coder")]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME, "a1", [], [], tasks);
    expect(messages.map((m) => [m.speaker, m.text, m.consult])).toEqual([
      [USER_SPEAKER, "@程序员 @审查员 一起看", undefined],
      ["r-coder", "@审查员 接口在哪？", { kind: "ask", peer: "r-review" }],
      ["r-review", "在 api/", { kind: "reply", peer: "r-coder" }],
      ["r-coder", "@审查员 还有吗？", { kind: "ask", peer: "r-review", state: "missed" }],
      ["r-coder", "改好了", undefined],
      ["r-review", "@程序员 改了哪些？", { kind: "ask", peer: "r-coder", state: "waiting" }],
    ]);
    expect(messages[0]).toMatchObject({ direct: true, mentions: ["r-coder", "r-review"] });
    expect(messages[1].time).toBe("t5");
  });

  it("同一张卡片再派时按「开始执行」分段，对上每次执行", () => {
    const turns = [
      turn("a1", [
        {
          type: "tool_call",
          seqNo: 1,
          toolCalls: [
            dispatch("c1", "r-coder", "t1"),
            dispatch("c2", "r-coder", "t1", "steer"),
            dispatch("c3", "r-coder", "t1"),
          ],
        },
      ]),
    ];
    const byCard = workersByCard(turns);
    expect(byCard.get("t1")).toEqual(["c1", "c3"]);
    const tasks = [
      card("t1", "c3", [
        step("start"),
        step("consult", "第一次", "r-review"),
        step("consult_reply", "答一", "r-review"),
        step("start"),
        step("steer", "补充"),
        step("consult", "第二次", "r-review"),
      ]),
      card("t9", "c9", [step("start"), step("consult", "只认卡片上的", "r-review")]),
    ];
    const steps = consultsByWorker(tasks, byCard);
    expect(steps.get("c1")?.map((s) => s.text)).toEqual(["第一次", "答一"]);
    expect(steps.get("c3")?.map((s) => s.text)).toEqual(["第二次"]);
    expect(steps.get("c9")?.map((s) => s.text)).toEqual(["只认卡片上的"]);
  });
});
