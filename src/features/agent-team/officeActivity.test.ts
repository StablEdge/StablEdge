import { describe, expect, it } from "vitest";
import type { TeamTask } from "../../generated/commands";
import { LEAD_SPEAKER, MEMBER_STATE } from "./constants";
import {
  MOVE_EVENT,
  officeActivity,
  SCREEN_KIND,
  toolScreen,
  waitingConsults,
  moveEvents,
} from "./officeActivity";
import type { TeamConversation, TeamMessage } from "./types";

const WRITER = "writer";
const REVIEWER = "reviewer";

function task(id: string, patch: Partial<TeamTask>): TeamTask {
  return {
    id,
    threadId: "office-1",
    memberId: WRITER,
    title: id,
    detail: "",
    status: "running",
    ticked: false,
    result: "",
    files: [],
    rejectReason: "",
    progress: [],
    attempt: 1,
    workerId: "w1",
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

function message(patch: Partial<TeamMessage>): TeamMessage {
  return { id: "m1", speaker: WRITER, text: "", time: "10:00", ...patch };
}

function conversation(patch: Partial<TeamConversation> = {}): TeamConversation {
  return {
    id: "office-1",
    teamId: "t1",
    title: "海报",
    updatedAt: "10:00",
    members: [{ roleId: WRITER, state: MEMBER_STATE.IDLE, queue: [] }],
    messages: [],
    ...patch,
  };
}

describe("toolScreen", () => {
  it("按工具名分屏幕；text_file 再按动作分查、写、改", () => {
    expect(toolScreen("web_search q")).toBe(SCREEN_KIND.SEARCH);
    expect(toolScreen("terminal ls")).toBe(SCREEN_KIND.TERMINAL);
    expect(toolScreen("creative_image")).toBe(SCREEN_KIND.IMAGE);
    expect(toolScreen("ask_colleague")).toBe(SCREEN_KIND.CHAT);
    expect(toolScreen("submit_task")).toBe(SCREEN_KIND.SUBMIT);
    expect(toolScreen("text_file read a.md")).toBe(SCREEN_KIND.SEARCH);
    expect(toolScreen("text_file write a.md")).toBe(SCREEN_KIND.WRITING);
    expect(toolScreen("text_file replace a.md")).toBe(SCREEN_KIND.EDIT);
    expect(toolScreen("unknown_tool")).toBe(SCREEN_KIND.WRITING);
  });
});

describe("waitingConsults / moveEvents", () => {
  it("只把还在等回答的提问算成问同事", () => {
    expect(
      waitingConsults([
        message({
          id: "a",
          consult: { kind: "ask", peer: REVIEWER, state: "waiting" },
        }),
        message({
          id: "b",
          consult: { kind: "ask", peer: REVIEWER, state: "missed" },
        }),
        message({ id: "c", consult: { kind: "reply", peer: WRITER } }),
      ]),
    ).toEqual([{ asker: WRITER, peer: REVIEWER }]);
  });

  it("负责人 @ 派活或补充要求、成员问负责人各成一次走动事件", () => {
    expect(
      moveEvents([
        message({
          id: "assign",
          speaker: LEAD_SPEAKER,
          direct: true,
          mentions: [WRITER, REVIEWER],
        }),
        message({
          id: "steer",
          speaker: LEAD_SPEAKER,
          direct: true,
          steer: true,
          mentions: [WRITER],
        }),
        message({ id: "ask", asksLead: true }),
        message({ id: "plain", speaker: LEAD_SPEAKER, text: "大家好" }),
      ]),
    ).toEqual([
      { id: "assign:writer", kind: MOVE_EVENT.ASSIGN, member: WRITER },
      { id: "assign:reviewer", kind: MOVE_EVENT.ASSIGN, member: REVIEWER },
      { id: "steer:writer", kind: MOVE_EVENT.STEER, member: WRITER },
      { id: "ask", kind: MOVE_EVENT.ASK_LEAD, member: WRITER },
    ]);
  });
});

describe("officeActivity", () => {
  it("工作中看最近工具；问同事时是聊天；没工具是在想", () => {
    const running = task("1", {
      status: "running",
      updatedAt: 2,
      progress: [
        { at: 0, kind: "start", text: "" },
        { at: 1, kind: "tool", text: "web_search 海报" },
      ],
    });
    const working = conversation({
      members: [{ roleId: WRITER, state: MEMBER_STATE.WORKING, queue: [] }],
    });
    expect(officeActivity(working, [running], true).members[WRITER]).toEqual({
      screen: SCREEN_KIND.SEARCH,
      fainted: false,
    });
    expect(
      officeActivity(
        {
          ...working,
          messages: [message({ consult: { kind: "ask", peer: REVIEWER, state: "waiting" } })],
        },
        [running],
        true,
      ).members[WRITER].screen,
    ).toBe(SCREEN_KIND.CHAT);
    expect(
      officeActivity(
        working,
        [task("1", { status: "running", progress: [{ at: 0, kind: "start", text: "" }] })],
        true,
      ).members[WRITER].screen,
    ).toBe(SCREEN_KIND.THINKING);
  });

  it("卡片被中断或自己发言失败时晕倒；再派活就不晕", () => {
    const interrupted = task("1", { status: "interrupted", updatedAt: 1 });
    const idle = conversation();
    expect(officeActivity(idle, [interrupted], false).members[WRITER]).toEqual({
      screen: SCREEN_KIND.BROKEN,
      fainted: true,
    });
    expect(
      officeActivity({ ...idle, messages: [message({ failed: true })] }, [], false).members[WRITER]
        .fainted,
    ).toBe(true);
    expect(
      officeActivity(
        {
          ...idle,
          members: [{ roleId: WRITER, state: MEMBER_STATE.WORKING, queue: [] }],
        },
        [interrupted],
        true,
      ).members[WRITER].fainted,
    ).toBe(false);
  });

  it("负责人屏幕：没在跑关着；有待验收在查；有人在干在想；否则在写", () => {
    const idle = conversation();
    expect(officeActivity(idle, [], false).leadScreen).toBe(SCREEN_KIND.OFF);
    expect(officeActivity(idle, [task("1", { status: "review" })], true).leadScreen).toBe(
      SCREEN_KIND.SEARCH,
    );
    expect(
      officeActivity(
        {
          ...idle,
          members: [{ roleId: WRITER, state: MEMBER_STATE.WORKING, queue: [] }],
        },
        [],
        true,
      ).leadScreen,
    ).toBe(SCREEN_KIND.THINKING);
    expect(officeActivity(idle, [], true).leadScreen).toBe(SCREEN_KIND.WRITING);
  });
});
