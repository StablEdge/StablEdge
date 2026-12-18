import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ChatSegment } from "../../../entities/chat/types";
import type { RenderRound } from "../../../stores/historyWindow";
import { segmentRoots } from "../../conversation-find/domTextRanges";

export type AnchorFocus = Pick<ChatSegment, "id" | "turnId">;

/** 手动翻页只移动视点，不改查找选中项，不伪造新的查找请求。 */
export function useAnchorFocus(
  focus: AnchorFocus | undefined,
  root: RefObject<HTMLDivElement | null>,
  rounds: RenderRound[],
  reveal: (id: string) => boolean,
) {
  const applied = useRef<AnchorFocus | undefined>(undefined);
  useLayoutEffect(() => {
    if (!focus || applied.current === focus) return;
    const round = rounds.find((item) => item.turns.some((turn) => turn.turnId === focus.turnId));
    if (!round || !reveal(round.id)) return;
    const frame = requestAnimationFrame(() => {
      const container = root.current;
      if (!container) return;
      const target =
        segmentRoots(container, focus.id)[0] ??
        [...container.querySelectorAll<HTMLElement>("[data-turn-id]")].find(
          (node) => node.dataset.turnId === focus.turnId,
        );
      if (!target) return;
      applied.current = focus;
      target.scrollIntoView?.({ block: "center", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, reveal, root, rounds]);
}
