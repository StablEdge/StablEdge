/**
 * 办公室场景里每个人此刻在干什么：从成员状态、群聊消息和任务卡片推出来，只读不改。
 *
 * - 屏幕：工作中的人看他那张卡最近一步调的工具（`tool` 步骤的文字以工具名开头，见 sidecar `describe_step`）；
 *   还没调工具就是在想，问同事时是聊天，断开时是断线。
 * - 晕倒：没在干活，而他最近一张卡被中断、或最近一次执行出错没做完；负责人再派活就醒。
 * - 走动：负责人派活 / 补充要求、成员问负责人是一次性的事件（按消息 id），问同事在等回答期间一直站在对方旁边。
 */
import type { TeamTask } from "../../generated/commands";
import { LEAD_SPEAKER, MEMBER_STATE } from "./constants";
import type { TeamConversation, TeamMessage } from "./types";

/** 电脑屏幕上的画面，见 `officeScreens`。 */
export const SCREEN_KIND = {
  OFF: "off",
  THINKING: "thinking",
  WRITING: "writing",
  SEARCH: "search",
  TERMINAL: "terminal",
  EDIT: "edit",
  IMAGE: "imagegen",
  CHAT: "chat",
  SUBMIT: "submit",
  BROKEN: "broken",
  QUEUED: "queued",
} as const;
export type ScreenKind = (typeof SCREEN_KIND)[keyof typeof SCREEN_KIND];

export interface MemberActivity {
  screen: ScreenKind;
  fainted: boolean;
}

export const MOVE_EVENT = { ASSIGN: "assign", STEER: "steer", ASK_LEAD: "askLead" } as const;
export type MoveEventKind = (typeof MOVE_EVENT)[keyof typeof MOVE_EVENT];

export interface MoveEvent {
  id: string;
  kind: MoveEventKind;
  member: string;
}

export interface Consult {
  asker: string;
  peer: string;
}

export interface OfficeActivity {
  members: Record<string, MemberActivity>;
  leadScreen: ScreenKind;
  consults: Consult[];
  events: MoveEvent[];
}

const TOOL_SCREENS: Record<string, ScreenKind> = {
  web_search: SCREEN_KIND.SEARCH,
  fetch_page: SCREEN_KIND.SEARCH,
  browser: SCREEN_KIND.SEARCH,
  take_screenshot: SCREEN_KIND.SEARCH,
  pdf_read: SCREEN_KIND.SEARCH,
  analyze_image: SCREEN_KIND.SEARCH,
  role_knowledge: SCREEN_KIND.SEARCH,
  terminal: SCREEN_KIND.TERMINAL,
  skill: SCREEN_KIND.TERMINAL,
  skill_install: SCREEN_KIND.TERMINAL,
  calculator: SCREEN_KIND.TERMINAL,
  creative_image: SCREEN_KIND.IMAGE,
  ask_colleague: SCREEN_KIND.CHAT,
  reply_colleague: SCREEN_KIND.CHAT,
  ask_lead: SCREEN_KIND.CHAT,
  submit_task: SCREEN_KIND.SUBMIT,
};
/** `text_file` 按动作分：读的算查资料，新写的算写，其余算改。 */
const READ_ACTIONS = new Set(["read", "list", "search", "find", "stat"]);
const WRITE_ACTIONS = new Set(["write", "create", "append"]);

export function toolScreen(step: string): ScreenKind {
  const [tool = "", action = ""] = step.trim().split(/\s+/);
  if (tool === "text_file") {
    if (READ_ACTIONS.has(action)) return SCREEN_KIND.SEARCH;
    return WRITE_ACTIONS.has(action) ? SCREEN_KIND.WRITING : SCREEN_KIND.EDIT;
  }
  return TOOL_SCREENS[tool] ?? SCREEN_KIND.WRITING;
}

function latestOf(tasks: TeamTask[], memberId: string, running = false): TeamTask | undefined {
  let latest: TeamTask | undefined;
  for (const task of tasks) {
    if (task.memberId !== memberId || (running && task.status !== "running")) continue;
    if (!latest || task.updatedAt > latest.updatedAt) latest = task;
  }
  return latest;
}

/** 这次执行（最近一个「开始执行」之后）调过的最后一个工具。 */
function currentTool(task: TeamTask | undefined): string | undefined {
  if (!task) return undefined;
  for (let index = task.progress.length - 1; index >= 0; index -= 1) {
    const step = task.progress[index];
    if (step.kind === "start") return undefined;
    if (step.kind === "tool") return step.text;
  }
  return undefined;
}

function lastOwnMessage(messages: TeamMessage[], memberId: string): TeamMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.speaker === memberId && !message.consult) return message;
  }
  return undefined;
}

export function waitingConsults(messages: TeamMessage[]): Consult[] {
  return messages.flatMap((message) =>
    message.consult?.kind === "ask" && message.consult.state === "waiting"
      ? [{ asker: message.speaker, peer: message.consult.peer }]
      : [],
  );
}

export function moveEvents(messages: TeamMessage[]): MoveEvent[] {
  return messages.flatMap((message): MoveEvent[] => {
    if (message.asksLead) {
      return [{ id: message.id, kind: MOVE_EVENT.ASK_LEAD, member: message.speaker }];
    }
    if (message.speaker !== LEAD_SPEAKER || !message.direct) return [];
    const kind = message.steer ? MOVE_EVENT.STEER : MOVE_EVENT.ASSIGN;
    return (message.mentions ?? []).map((member) => ({
      id: `${message.id}:${member}`,
      kind,
      member,
    }));
  });
}

export function officeActivity(
  conversation: TeamConversation,
  tasks: TeamTask[],
  streaming: boolean,
): OfficeActivity {
  const consults = waitingConsults(conversation.messages);
  const members: Record<string, MemberActivity> = {};
  for (const member of conversation.members) {
    const working = member.state === MEMBER_STATE.WORKING;
    const latest = latestOf(tasks, member.roleId);
    const failed = lastOwnMessage(conversation.messages, member.roleId);
    const fainted =
      !working &&
      member.state !== MEMBER_STATE.DISMISSED &&
      (latest?.status === "interrupted" || Boolean(failed?.failed && !failed.asksLead));
    const tool = currentTool(latestOf(tasks, member.roleId, true));
    const screen = working
      ? consults.some((consult) => consult.asker === member.roleId)
        ? SCREEN_KIND.CHAT
        : tool
          ? toolScreen(tool)
          : SCREEN_KIND.THINKING
      : fainted
        ? SCREEN_KIND.BROKEN
        : member.queue.length > 0
          ? SCREEN_KIND.QUEUED
          : streaming && latest?.status === "review"
            ? SCREEN_KIND.SUBMIT
            : SCREEN_KIND.OFF;
    members[member.roleId] = { screen, fainted };
  }
  const anyWorking = conversation.members.some((member) => member.state === MEMBER_STATE.WORKING);
  const leadScreen = !streaming
    ? SCREEN_KIND.OFF
    : tasks.some((task) => task.status === "review")
      ? SCREEN_KIND.SEARCH
      : anyWorking
        ? SCREEN_KIND.THINKING
        : SCREEN_KIND.WRITING;
  return { members, leadScreen, consults, events: moveEvents(conversation.messages) };
}
