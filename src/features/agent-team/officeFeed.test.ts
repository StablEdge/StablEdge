import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../entities/chat/renderTypes";
import type { WorkerInfo } from "../../entities/chat/workerTypes";
import { LEAD_SPEAKER, MEMBER_STATE, NOTICE_SPEAKER, USER_SPEAKER } from "./constants";
import {
  directMembersOf,
  dispatchOf,
  memberRoleOf,
  officeMembers,
  officeMessages,
} from "./officeFeed";
import { testTeam } from "./teamTestHost";

const MEMBERS = [
  { id: "r-coder", name: "程序员" },
  { id: "r-review", name: "审查员" },
];
const TIME = () => "10:00";

function worker(id: string, roleId: string, patch: Partial<WorkerInfo>): WorkerInfo {
  return { id, title: "任务", instanceId: `team:${roleId}`, status: "running", ...patch };
}

function assistantTurn(turnId: string, parts: RenderTurn["parts"]): RenderTurn {
  return { turnId, role: "assistant", createdAt: 0, endedAt: 0, parts, toolCalls: [] };
}

function userTurn(turnId: string, text: string): RenderTurn {
  return {
    turnId,
    role: "user",
    createdAt: 0,
    endedAt: 0,
    userText: text,
    parts: [],
    toolCalls: [],
  };
}

describe("officeFeed", () => {
  it("只把带 team: 前缀的 worker 认成成员", () => {
    expect(memberRoleOf({ instanceId: "team:r-coder" })).toBe("r-coder");
    expect(memberRoleOf({ instanceId: "researcher" })).toBeNull();
    expect(memberRoleOf({ instanceId: "team:" })).toBeNull();
    expect(memberRoleOf({})).toBeNull();
  });

  it("@ 到的成员都直接交办，按 @ 的先后", () => {
    expect(directMembersOf("@程序员 修一下", MEMBERS)).toEqual(["r-coder"]);
    expect(directMembersOf("@审查员 和 @程序员 一起看", MEMBERS)).toEqual(["r-review", "r-coder"]);
    expect(directMembersOf("大家看看", MEMBERS)).toEqual([]);
  });

  it("用户、负责人和做完的成员各说各的，审批卡归负责人", () => {
    const turns = [
      userTurn("u1", "@程序员 修一下"),
      assistantTurn("a1", [
        {
          type: "worker_group",
          seqNo: 2,
          workerGroup: {
            allDone: false,
            workers: [
              worker("w1", "r-coder", { status: "done", answer: "修好了" }),
              worker("w2", "r-review", { status: "error" }),
              worker("w3", "r-review", { status: "running" }),
              { id: "w4", title: "子代理", instanceId: "researcher", status: "done" },
            ],
          },
        },
        {
          type: "ask_question",
          seqNo: 3,
          questionId: "q1",
          question: "要不要提交？",
          options: [],
          allowMultiple: false,
        },
        { type: "output", seqNo: 4, content: "都处理完了", segmentId: "s4" },
        { type: "output", seqNo: 5, content: "  " },
      ]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME, "a1");
    expect(messages.map((message) => message.speaker)).toEqual([
      USER_SPEAKER,
      "r-coder",
      "r-review",
      LEAD_SPEAKER,
      LEAD_SPEAKER,
    ]);
    expect(messages[0]).toMatchObject({ direct: true, mentions: ["r-coder"] });
    expect(messages[1]).toMatchObject({ text: "修好了", failed: false });
    expect(messages[2]).toMatchObject({ failed: true });
    expect(messages[3].card?.type).toBe("ask_question");
    expect(messages[4]).toMatchObject({ text: "都处理完了", streaming: true });
    expect(messages[4].body?.parts.map((part) => part.seqNo)).toEqual([4, 5]);
  });

  it("负责人的思考与普通工具并进同一条发言，团队工具把发言断开", () => {
    const turns = [
      assistantTurn("a1", [
        { type: "thinking", seqNo: 1, content: "先查资料" },
        {
          type: "tool_call",
          seqNo: 2,
          toolCalls: [
            { toolCallId: "c1", toolName: "web_search", input: "{}" },
            {
              toolCallId: "c2",
              toolName: "team_member",
              input: '{"member":"r-coder","task":"做"}',
            },
          ],
        },
        { type: "output", seqNo: 3, content: "交给程序员了" },
      ]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME);
    expect(messages.map((m) => [m.id, m.text])).toEqual([
      ["a1-1", ""],
      ["a1-2-c2", "@程序员 做"],
      ["a1-3", "交给程序员了"],
    ]);
    const [first] = messages;
    expect(first.body?.turnId).toBe("a1-1");
    const tools = first.body?.parts.flatMap((part) =>
      part.type === "tool_call" ? part.toolCalls.map((call) => call.toolName) : [part.type],
    );
    expect(tools).toEqual(["thinking", "web_search"]);
  });

  it("负责人这一轮的产出文件挂在他最后一条发言上，没有发言就单独一条", () => {
    const output = (id: string, turnId: string) => ({
      id,
      turnId,
      file_name: `${id}.md`,
      stored_path: `/out/${id}.md`,
      file_size: 1,
    });
    const turns = [
      assistantTurn("a1", [{ type: "output", seqNo: 1, content: "写好了" }]),
      assistantTurn("a2", [
        {
          type: "ask_question",
          seqNo: 1,
          questionId: "q1",
          question: "要哪种？",
          options: [],
          allowMultiple: false,
        },
      ]),
    ];
    const outputs = [output("o1", "a1"), output("o2", "a2"), output("o3", "")];
    const messages = officeMessages(turns, MEMBERS, TIME, undefined, [], outputs);
    expect(messages.map((m) => [m.id, m.outputs?.map((o) => o.id)])).toEqual([
      ["a1-1", ["o1"]],
      ["a2-1", undefined],
      ["a2-outputs", ["o2"]],
    ]);
  });

  it("超预算提醒每轮只出一次，成员交付带上文件和过程入口", () => {
    const wait = (budget: unknown, events: unknown[] = []) => ({
      toolCallId: `c${events.length}`,
      toolName: "team_wait",
      input: "{}",
      output: JSON.stringify({ events, budget }),
    });
    const delivered = { type: "delivered", worker_id: "w1", ticked: true, files: ["a.md", ""] };
    const turns = [
      assistantTurn("a1", [
        {
          type: "worker_group",
          seqNo: 1,
          workerGroup: {
            allDone: true,
            workers: [
              worker("w1", "r-coder", {
                status: "done",
                answer: "好了",
                instanceThreadId: "th-coder",
              }),
            ],
          },
        },
        {
          type: "tool_call",
          seqNo: 2,
          toolCalls: [
            wait({ spent: 300, limit: 200 }, [delivered]),
            wait({ spent: 400, limit: 200 }),
          ],
        },
      ]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME);
    expect(messages[0]).toMatchObject({
      ticked: true,
      files: ["a.md"],
      process: { threadId: "th-coder", workerId: "w1" },
    });
    const notices = messages.filter((m) => m.budget);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      speaker: NOTICE_SPEAKER,
      budget: { spent: 300, limit: 200 },
    });
  });

  it("成员向负责人提问时，问题作为他的发言并标出来", () => {
    const turns = [
      assistantTurn("a1", [
        {
          type: "worker_group",
          seqNo: 1,
          workerGroup: {
            allDone: true,
            workers: [
              worker("w1", "r-coder", { status: "done", answer: "面向谁？", asksLead: true }),
              worker("w2", "r-review", { status: "done", answer: "没问题" }),
            ],
          },
        },
      ]),
    ];
    const [asked, reported] = officeMessages(turns, MEMBERS, TIME);
    expect(asked).toMatchObject({ speaker: "r-coder", text: "面向谁？", asksLead: true });
    expect(reported.asksLead).toBeUndefined();
  });

  it("负责人派活在群里显示为 @ 成员，参数不完整或成员不在名单里就不显示", () => {
    const call = (id: string, input: string, toolName = "team_member") => ({
      toolCallId: id,
      toolName,
      input,
    });
    expect(dispatchOf(call("c", '{"member":"程序员","task":" 修登录 "}'), MEMBERS)).toEqual({
      member: MEMBERS[0],
      task: "修登录",
      steer: false,
    });
    expect(dispatchOf(call("c", '{"member":"r-coder","task":'), MEMBERS)).toBeNull();
    expect(dispatchOf(call("c", '{"member":"r-x","task":"做"}'), MEMBERS)).toBeNull();
    expect(
      dispatchOf(call("c", '{"member":"r-coder","task":"做"}', "web_search"), MEMBERS),
    ).toBeNull();

    const turns = [
      userTurn("u1", "大家介绍一下"),
      assistantTurn("a1", [
        {
          type: "tool_call",
          seqNo: 1,
          toolCalls: [
            call("c1", '{"member":"r-coder","task":"介绍你自己"}'),
            call("c2", '{"member":"r-review","task":"介绍你自己"}'),
          ],
        },
      ]),
      userTurn("u2", "@程序员 修一下"),
      assistantTurn("a2", [
        {
          type: "tool_call",
          seqNo: 1,
          toolCalls: [call("c3", '{"member":"r-coder","task":"修一下"}')],
        },
      ]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME);
    expect(messages.map((message) => message.speaker)).toEqual([
      USER_SPEAKER,
      LEAD_SPEAKER,
      LEAD_SPEAKER,
      USER_SPEAKER,
    ]);
    expect(messages[1]).toMatchObject({
      text: "@程序员 介绍你自己",
      mentions: ["r-coder"],
      direct: true,
    });
    expect(messages[2].mentions).toEqual(["r-review"]);
  });

  it("补充要求、验收、中途发言与打勾都从负责人的团队工具结果里还原", () => {
    const call = (id: string, toolName: string, input: unknown, output?: unknown) => ({
      toolCallId: id,
      toolName,
      input: JSON.stringify(input),
      ...(output === undefined ? {} : { output: JSON.stringify(output) }),
    });
    const wait = {
      events: [
        { type: "user_message", text: "只看今年的" },
        { type: "delivered", member: "r-coder", worker_id: "w1", ticked: true },
        { type: "delivered", member: "r-review", worker_id: "w2", ticked: false },
      ],
    };
    const turns = [
      assistantTurn("a1", [
        {
          type: "worker_group",
          seqNo: 1,
          workerGroup: {
            allDone: true,
            workers: [
              worker("w1", "r-coder", { status: "done", answer: "表格整理好了" }),
              worker("w2", "r-review", { status: "done", answer: "只看了一半" }),
              worker("w3", "r-review", { status: "done", answer: "第 1 期的结论" }),
            ],
          },
        },
        {
          type: "tool_call",
          seqNo: 2,
          toolCalls: [
            call("c1", "team_wait", {}, wait),
            call("c2", "team_member", { action: "steer", member: "r-coder", task: "加上价格" }),
            call(
              "c3",
              "team_task",
              { action: "accept", task_id: "t1" },
              { ok: true, title: "整理表格" },
            ),
            call(
              "c4",
              "team_task",
              { action: "reject", task_id: "t2", reason: " 太少 " },
              {
                ok: true,
                title: "审查",
              },
            ),
            call("c5", "team_task", { action: "accept", task_id: "t9" }, "Error: 不在待验收"),
            call("c6", "team_task", { action: "list" }, { tasks: [] }),
          ],
        },
      ]),
    ];
    const messages = officeMessages(turns, MEMBERS, TIME);
    expect(messages.map((message) => [message.speaker, message.ticked])).toEqual([
      ["r-coder", true],
      ["r-review", false],
      ["r-review", undefined],
      [USER_SPEAKER, undefined],
      [LEAD_SPEAKER, undefined],
      [LEAD_SPEAKER, undefined],
      [LEAD_SPEAKER, undefined],
    ]);
    expect(messages[3]).toMatchObject({ text: "只看今年的", relay: "relayed" });
    expect(messages[4]).toMatchObject({
      text: "@程序员 加上价格",
      steer: true,
      mentions: ["r-coder"],
    });
    expect(messages[5].verdict).toEqual({ accepted: true, title: "整理表格", reason: "" });
    expect(messages[6].verdict).toEqual({ accepted: false, title: "审查", reason: "太少" });
  });

  it("只有正在流式那一轮里没做完的成员算工作中", () => {
    const team = testTeam("t1", "r-lead", ["r-coder", "r-review"]);
    const turns = [
      assistantTurn("a1", [
        {
          type: "worker_group",
          seqNo: 1,
          workerGroup: {
            allDone: false,
            workers: [worker("w1", "r-coder", { task: "修登录" })],
          },
        },
      ]),
    ];
    const live = officeMembers(team, turns, "a1");
    expect(live[0]).toMatchObject({ state: MEMBER_STATE.WORKING, activity: "修登录" });
    expect(live[1].state).toBe(MEMBER_STATE.IDLE);
    expect(officeMembers(team, turns).every((m) => m.state === MEMBER_STATE.IDLE)).toBe(true);
  });

  it("换项目的分界线插在之后的第一轮之前，没有之后的轮次就放最后", () => {
    const turns = [
      { ...userTurn("u1", "第一句"), createdAt: 10 },
      { ...userTurn("u2", "第二句"), createdAt: 30 },
    ];
    const dividers = [
      { id: "d1", at: 20, text: "切到 B" },
      { id: "d2", at: 40, text: "切到 C" },
    ];
    const messages = officeMessages(turns, MEMBERS, TIME, undefined, dividers);
    expect(messages.map((m) => [m.speaker, m.text])).toEqual([
      [USER_SPEAKER, "第一句"],
      [NOTICE_SPEAKER, "切到 B"],
      [USER_SPEAKER, "第二句"],
      [NOTICE_SPEAKER, "切到 C"],
    ]);
  });
});
