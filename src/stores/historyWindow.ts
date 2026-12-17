/**
 * 单窗口渲染的"轮次增量加载"裁剪（纯函数，可单测）。
 *
 * 目的：长会话里历史轮次累积的 Markdown / 工具卡片 / thinking DOM 会让滚动与
 * 重渲染变慢。这里**只裁剪渲染**，不动发送上下文、不删已落盘历史：默认只渲染最近
 * 若干轮，用户向上滚动到顶时再增量加载更早的轮次（infinite scroll）。
 *
 * 口径："轮"以 user turn 为分界。轮次窗口不夹断单条消息内容，也不再把已加载
 * 轮次替换成折叠卡；检索命中较早轮次时可直接扩大窗口并挂载真实 DOM。
 */
import type { RenderTurn } from "../entities/chat/types";
import { partIsPlanAnchor } from "../entities/chat/planAnchor";

/** 首屏渲染的对话轮数（以 user turn 计）。 */
export const RENDER_INITIAL_ROUNDS = 10;

/** 每次向上加载更早历史时追加的轮数。 */
export const RENDER_ROUNDS_BATCH = 10;

export interface RenderRound {
  id: string;
  turns: RenderTurn[];
}

/** 统计 turns 中的对话轮数（user turn 数）。 */
export function countUserRounds(turns: RenderTurn[]): number {
  let n = 0;
  for (const t of turns) if (t.role === "user") n += 1;
  return n;
}

/** 按 user turn 分组为轮；无 user 起始的前置 assistant 输出作为一轮处理。 */
export function groupTurnsIntoRounds(turns: RenderTurn[]): RenderRound[] {
  const rounds: RenderRound[] = [];
  let current: RenderTurn[] = [];

  const push = () => {
    if (current.length === 0) return;
    rounds.push({
      id: current[0].turnId,
      turns: current,
    });
  };

  for (const turn of turns) {
    if (turn.role === "user") {
      push();
      current = [turn];
    } else {
      current.push(turn);
    }
  }
  push();
  return rounds;
}

/**
 * 返回最近 `maxRounds` 轮对应的尾部 turns（完整 turn，不按字符夹断）。
 * 轮数不足时返回全部；`maxRounds <= 0` 视为不裁剪返回全部。
 */
export function takeRecentRounds(turns: RenderTurn[], maxRounds: number): RenderTurn[] {
  if (turns.length === 0 || maxRounds <= 0) return turns;
  let userSeen = 0;
  let startIndex = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "user") {
      userSeen += 1;
      if (userSeen === maxRounds) {
        startIndex = i;
        break;
      }
    }
  }
  return turns.slice(startIndex);
}

function turnContainsSegment(turn: RenderTurn, segmentId: string): boolean {
  if (turn.userSegmentId === segmentId) return true;
  return turn.parts.some(
    (part) =>
      ((part.type === "output" || part.type === "thinking") && part.segmentId === segmentId) ||
      partIsPlanAnchor(part, segmentId),
  );
}

/** 含指定 segment 的轮次 id；找不到时返回 null。 */
export function roundIdForSegment(rounds: RenderRound[], segmentId: string): string | null {
  const round = rounds.find((item) =>
    item.turns.some((turn) => turnContainsSegment(turn, segmentId)),
  );
  return round?.id ?? null;
}

/** 返回为了挂载指定 segment 所需的最近轮次数；找不到时返回 null。 */
export function roundsNeededForSegment(turns: RenderTurn[], segmentId: string): number | null {
  const rounds = groupTurnsIntoRounds(turns);
  const targetIndex = rounds.findIndex((round) =>
    round.turns.some((turn) => turnContainsSegment(turn, segmentId)),
  );
  return targetIndex < 0 ? null : rounds.length - targetIndex;
}

export interface LatestRoundSplit {
  head: RenderTurn[];
  userTurn: RenderTurn | null;
  restTurns: RenderTurn[];
}

/** 按最后一个 user turn 切出最新一轮，供 UI 把该轮限定在同一个 sticky 容器内。 */
export function splitLatestRound(turns: RenderTurn[]): LatestRoundSplit {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "user") {
      return {
        head: turns.slice(0, i),
        userTurn: turns[i],
        restTurns: turns.slice(i + 1),
      };
    }
  }
  return { head: turns, userTurn: null, restTurns: [] };
}
