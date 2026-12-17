/**
 * 成员之间的一问一答：从任务卡片的过程（`consult` / `consult_reply`）还原成群聊消息。
 *
 * 卡片按「开始执行」分段，每段对应负责人的一次派活（`workersByCard`），问答画在那次执行的成员发言之前。
 * 回答是空文字表示没等到（超时，或对方没回答就结束了），提问还没有回答且他还在做时算在等。
 */
import type { TaskProgress, TeamTask } from "../../generated/commands";
import { MENTION_PREFIX } from "./constants";
import type { MentionTarget } from "./mentions";
import type { TeamMessage } from "./types";

const CONSULT_KINDS: ReadonlySet<TaskProgress["kind"]> = new Set(["consult", "consult_reply"]);

/** 每次执行里的问答步骤，按 worker id。 */
export function consultsByWorker(
  tasks: TeamTask[],
  workersByCard: Map<string, string[]>,
): Map<string, TaskProgress[]> {
  const result = new Map<string, TaskProgress[]>();
  for (const task of tasks) {
    const workers = workersByCard.get(task.id) ?? (task.workerId ? [task.workerId] : []);
    const segments: TaskProgress[][] = [];
    for (const step of task.progress) {
      if (step.kind === "start") segments.push([]);
      else if (CONSULT_KINDS.has(step.kind)) segments.at(-1)?.push(step);
    }
    // 从最近一次往前对齐：卡片过程放不下时丢的是最早的步骤。
    workers.forEach((workerId, index) => {
      const steps = segments[segments.length - workers.length + index];
      if (steps?.length) result.set(workerId, steps);
    });
  }
  return result;
}

export function consultMessages(
  id: string,
  askerId: string,
  steps: TaskProgress[],
  running: boolean,
  members: MentionTarget[],
  formatTime: (ms: number) => string,
): TeamMessage[] {
  const nameOf = (roleId: string) => members.find((member) => member.id === roleId)?.name ?? roleId;
  return steps.flatMap((step, index): TeamMessage[] => {
    const peer = step.peer ?? "";
    const base = { id: `${id}-consult-${index}`, time: formatTime(step.at) };
    if (step.kind === "consult_reply") {
      if (!step.text) return [];
      return [
        { ...base, speaker: peer, text: step.text, consult: { kind: "reply", peer: askerId } },
      ];
    }
    const reply = steps[index + 1]?.kind === "consult_reply" ? steps[index + 1] : undefined;
    const state = reply ? (reply.text ? undefined : "missed") : running ? "waiting" : "missed";
    return [
      {
        ...base,
        speaker: askerId,
        text: `${MENTION_PREFIX}${nameOf(peer)} ${step.text}`,
        consult: { kind: "ask", peer, ...(state ? { state } : {}) },
      },
    ];
  });
}
