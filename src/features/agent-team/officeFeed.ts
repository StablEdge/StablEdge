/**
 * 把办公室对话的 render turns 换成群聊消息与成员状态。
 *
 * 负责人一段连续的思考、普通工具与正文合成一条发言，原样交给对话页的正文渲染；
 * 他的每次 `team_member` 调用当成在群里 @ 成员派活（或补充要求），`team_task` 的验收、
 * `team_wait` 交回的用户中途发言与预算提醒也各算一条，并在这里把发言断开。
 * 成员的 `worker_*` 事件按 `instance_id`（`team:<角色 id>`）认人，做完的结论当成员发言，
 * 打没打勾与交付的文件见 `officeEvents`，成员之间的问答见 `officeConsults`。
 */
import type { AgentFileOutput, RenderTurn } from "../../entities/chat/renderTypes";
import type { WorkerInfo } from "../../entities/chat/workerTypes";
import type { TeamTask } from "../../generated/commands";
import {
  LEAD_SPEAKER,
  MEMBER_ACTION_STEER,
  MEMBER_INSTANCE_PREFIX,
  MEMBER_STATE,
  MENTION_PREFIX,
  NOTICE_SPEAKER,
  OFFICE_EVENT,
  TEAM_FEED_TOOLS,
  TEAM_MEMBER_TOOL,
  USER_SPEAKER,
} from "./constants";
import { findMentions, type MentionTarget } from "./mentions";
import { consultMessages, consultsByWorker } from "./officeConsults";
import {
  budgetOf,
  deliveriesByWorker,
  verdictOf,
  waitEvents,
  workersByCard,
  type Delivery,
} from "./officeEvents";
import type { RunMember, Team, TeamMessage } from "./types";

type ToolCall = RenderTurn["toolCalls"][number];
type Part = RenderTurn["parts"][number];

const FINISHED: ReadonlySet<WorkerInfo["status"]> = new Set(["done", "error", "cancelled"]);

/** 成员 worker 对应的角色 id；不是团队成员（普通子代理）时为 `null`。 */
export function memberRoleOf(worker: Pick<WorkerInfo, "instanceId">): string | null {
  const instanceId = worker.instanceId ?? "";
  return instanceId.startsWith(MEMBER_INSTANCE_PREFIX)
    ? instanceId.slice(MEMBER_INSTANCE_PREFIX.length) || null
    : null;
}

/** 用户 @ 的成员，按 @ 的先后；这句话直接交给他们，不经负责人分派。 */
export function directMembersOf(text: string, members: MentionTarget[]): string[] {
  return findMentions(text, members);
}

/** 负责人派活（或补充要求）的对象与内容；参数还在流式拼接、或成员不在名单里时为 `null`。 */
export function dispatchOf(
  call: Pick<ToolCall, "toolName" | "input">,
  members: MentionTarget[],
): { member: MentionTarget; task: string; steer: boolean } | null {
  if (call.toolName !== TEAM_MEMBER_TOOL) return null;
  let args: unknown;
  try {
    args = JSON.parse(call.input);
  } catch {
    return null;
  }
  if (!args || typeof args !== "object") return null;
  const { member, task, action } = args as Record<string, unknown>;
  if (typeof member !== "string" || typeof task !== "string" || !task.trim()) return null;
  const target = members.find((item) => item.id === member || item.name === member);
  return target
    ? { member: target, task: task.trim(), steer: action === MEMBER_ACTION_STEER }
    : null;
}

function callMessages(
  key: string,
  call: ToolCall,
  members: MentionTarget[],
  time: string,
  directMembers: string[],
): TeamMessage[] {
  const id = `${key}-${call.toolCallId}`;
  const verdict = verdictOf(call);
  if (verdict) return [{ id, speaker: LEAD_SPEAKER, text: "", time, verdict }];
  const relayed = waitEvents(call).filter((event) => event.type === OFFICE_EVENT.USER_MESSAGE);
  if (relayed.length > 0) {
    return relayed.map((event, index) => ({
      id: `${id}-${index}`,
      speaker: USER_SPEAKER,
      text: event.text,
      time,
      relay: "relayed" as const,
    }));
  }
  const dispatch = dispatchOf(call, members);
  // 用户已经直接 @ 了这个人，原话就是任务，不再让负责人复述一遍。
  if (!dispatch || (directMembers.includes(dispatch.member.id) && !dispatch.steer)) return [];
  return [
    {
      id,
      speaker: LEAD_SPEAKER,
      text: `${MENTION_PREFIX}${dispatch.member.name} ${dispatch.task}`,
      time,
      mentions: [dispatch.member.id],
      direct: true,
      ...(dispatch.steer ? { steer: true } : {}),
    },
  ];
}

function workerMessages(
  key: string,
  workers: WorkerInfo[],
  time: string,
  deliveries: Map<string, Delivery>,
  consult: (key: string, roleId: string, worker: WorkerInfo) => TeamMessage[],
): TeamMessage[] {
  return workers.flatMap((worker) => {
    const roleId = memberRoleOf(worker);
    if (!roleId) return [];
    const consults = consult(`${key}-${worker.id}`, roleId, worker);
    if (!FINISHED.has(worker.status)) return consults;
    const delivery =
      worker.status === "done" && !worker.asksLead ? deliveries.get(worker.id) : undefined;
    return [
      ...consults,
      {
        id: `${key}-${worker.id}`,
        speaker: roleId,
        text: worker.answer ?? "",
        time,
        markdown: true,
        failed: worker.status !== "done",
        ...(worker.asksLead ? { asksLead: true } : {}),
        ...(delivery ? { ticked: delivery.ticked } : {}),
        ...(delivery?.files.length ? { files: delivery.files } : {}),
        ...(worker.instanceThreadId
          ? { process: { threadId: worker.instanceThreadId, workerId: worker.id } }
          : {}),
      },
    ];
  });
}

/** 负责人发言里照常显示的片段；团队工具、提问与审批、成员结论另画成群聊消息。 */
function plainPart(part: Part): Part | null {
  if (part.type === "worker_group" || part.type === "ask_question") return null;
  if (part.type === "tool_permission") return null;
  if (part.type !== "tool_call") return part;
  const toolCalls = part.toolCalls.filter((call) => !TEAM_FEED_TOOLS.has(call.toolName));
  if (toolCalls.length === part.toolCalls.length) return part;
  return toolCalls.length > 0 ? { ...part, toolCalls } : null;
}

/** 与 `AssistantTurnBody` 的判断一致：全是空白文字或只有 todo 时那段不出气泡。 */
function visible(parts: Part[]): boolean {
  return parts.some((part) => {
    if (part.type === "thinking" || part.type === "output") return part.content.trim().length > 0;
    if (part.type === "tool_call")
      return part.toolCalls.some((call) => call.toolName !== "todo_write");
    return true;
  });
}

function outputText(parts: Part[]): string {
  return parts
    .flatMap((part) => (part.type === "output" ? [part.content.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
}

/** 群聊里的一条分界线（如换项目），按 `at` 插在之后的第一轮之前。 */
export interface OfficeDivider {
  id: string;
  at: number;
  text: string;
}

export function officeMessages(
  turns: RenderTurn[],
  members: MentionTarget[],
  formatTime: (ms: number) => string,
  streamingTurnId?: string,
  dividers: OfficeDivider[] = [],
  outputs: AgentFileOutput[] = [],
  tasks: TeamTask[] = [],
): TeamMessage[] {
  let directMembers: string[] = [];
  let nextDivider = 0;
  const deliveries = deliveriesByWorker(turns);
  const consults = consultsByWorker(tasks, workersByCard(turns));
  const consult = (key: string, roleId: string, worker: WorkerInfo) =>
    consultMessages(
      key,
      roleId,
      consults.get(worker.id) ?? [],
      worker.status === "running",
      members,
      formatTime,
    );
  const outputsByTurn = new Map<string, AgentFileOutput[]>();
  for (const output of outputs) {
    if (!output.turnId) continue;
    outputsByTurn.set(output.turnId, [...(outputsByTurn.get(output.turnId) ?? []), output]);
  }
  const dividersUntil = (at: number): TeamMessage[] => {
    const due: TeamMessage[] = [];
    while (nextDivider < dividers.length && dividers[nextDivider].at <= at) {
      const divider = dividers[nextDivider++];
      due.push({
        id: divider.id,
        speaker: NOTICE_SPEAKER,
        text: divider.text,
        time: formatTime(divider.at),
      });
    }
    return due;
  };
  const messages = turns.flatMap((turn): TeamMessage[] => [
    ...dividersUntil(turn.createdAt),
    ...turnMessages(turn),
  ]);
  return [...messages, ...dividersUntil(Number.POSITIVE_INFINITY)];

  function turnMessages(turn: RenderTurn): TeamMessage[] {
    const time = formatTime(turn.createdAt);
    if (turn.role === "user") {
      const text = turn.userText ?? "";
      directMembers = directMembersOf(text, members);
      return [
        {
          id: turn.turnId,
          speaker: USER_SPEAKER,
          text,
          time,
          ...(directMembers.length > 0 ? { mentions: directMembers, direct: true } : {}),
        },
      ];
    }
    const streaming = turn.turnId === streamingTurnId;
    const messages: TeamMessage[] = [];
    let group: Part[] = [];
    let budgetShown = false;
    const flush = (last: boolean) => {
      if (visible(group)) {
        const id = `${turn.turnId}-${group[0].seqNo}`;
        messages.push({
          id,
          speaker: LEAD_SPEAKER,
          text: outputText(group),
          time,
          body: { ...turn, turnId: id, parts: group },
          streaming: streaming && last,
        });
      }
      group = [];
    };
    const feedMessages = (part: Part): TeamMessage[] => {
      const key = `${turn.turnId}-${part.seqNo}`;
      if (part.type === "tool_call") {
        return part.toolCalls.flatMap((call) => {
          const budget = budgetShown ? null : budgetOf(call);
          budgetShown ||= Boolean(budget);
          const notice: TeamMessage[] = budget
            ? [
                {
                  id: `${key}-${call.toolCallId}-budget`,
                  speaker: NOTICE_SPEAKER,
                  text: "",
                  time,
                  budget,
                },
              ]
            : [];
          return [...callMessages(key, call, members, time, directMembers), ...notice];
        });
      }
      if (part.type === "worker_group") {
        return workerMessages(key, part.workerGroup.workers, time, deliveries, consult);
      }
      if (part.type === "ask_question" || part.type === "tool_permission") {
        return [{ id: key, speaker: LEAD_SPEAKER, text: "", time, card: part }];
      }
      return [];
    };
    for (const part of turn.parts) {
      const plain = plainPart(part);
      if (plain) group.push(plain);
      const feed = feedMessages(part);
      if (feed.length > 0) {
        flush(false);
        messages.push(...feed);
      }
    }
    flush(true);
    return withOutputs(turn, messages, time);
  }

  function withOutputs(turn: RenderTurn, messages: TeamMessage[], time: string): TeamMessage[] {
    const files = outputsByTurn.get(turn.turnId);
    if (!files?.length) return messages;
    const last = messages.at(-1);
    if (last?.speaker === LEAD_SPEAKER && !last.card) {
      return [...messages.slice(0, -1), { ...last, outputs: files }];
    }
    return [
      ...messages,
      { id: `${turn.turnId}-outputs`, speaker: LEAD_SPEAKER, text: "", time, outputs: files },
    ];
  }
}

/** 正在流式的那一轮里还没做完的成员算工作中；其余都在休息（阶段二还没有排队）。 */
export function officeMembers(
  team: Team,
  turns: RenderTurn[],
  streamingTurnId?: string,
): RunMember[] {
  const working = new Map<string, WorkerInfo>();
  const current = streamingTurnId
    ? turns.find((turn) => turn.turnId === streamingTurnId)
    : undefined;
  for (const part of current?.parts ?? []) {
    if (part.type !== "worker_group") continue;
    for (const worker of part.workerGroup.workers) {
      const roleId = memberRoleOf(worker);
      if (roleId && worker.status === "running") working.set(roleId, worker);
    }
  }
  return team.memberRoleIds.map((roleId) => {
    const worker = working.get(roleId);
    return worker
      ? {
          roleId,
          state: MEMBER_STATE.WORKING,
          activity: worker.task || worker.title,
          queue: [],
        }
      : { roleId, state: MEMBER_STATE.IDLE, queue: [] };
  });
}
