import { useMemo, useRef } from "react";
import type { RenderTurn } from "../../../stores/chatStore";
import { groupTurnsIntoRounds, type RenderRound } from "../../../stores/historyWindow";

/**
 * 分组后的轮次按 id 复用上一帧的对象（成员 turn 引用都没变时），让 `RoundBlock` 的 memo
 * 生效：流式期间只有最新一轮重渲，历史轮不随会话长度逐帧重走协调。
 */
export function useStableRounds(turns: RenderTurn[]): RenderRound[] {
  const cacheRef = useRef(new Map<string, RenderRound>());
  return useMemo(() => {
    const next = new Map<string, RenderRound>();
    const rounds = groupTurnsIntoRounds(turns).map((round) => {
      const previous = cacheRef.current.get(round.id);
      const stable =
        previous &&
        previous.turns.length === round.turns.length &&
        previous.turns.every((turn, index) => turn === round.turns[index])
          ? previous
          : round;
      next.set(round.id, stable);
      return stable;
    });
    cacheRef.current = next;
    return rounds;
  }, [turns]);
}
