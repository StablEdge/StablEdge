import { useEffect } from "react";
import { isCardTimeoutCategory } from "../../../entities/chat/cardTimeouts";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";

/** 卡片所属类别当前是否不限时；类别未知时视为限时。 */
export function useCardUntimed(category: string | undefined): boolean {
  const ensureLoaded = useCardTimeoutStore((s) => s.ensureLoaded);
  const untimed = useCardTimeoutStore(
    (s) => isCardTimeoutCategory(category) && s.untimed.includes(category),
  );
  useEffect(() => {
    if (category) void ensureLoaded();
  }, [category, ensureLoaded]);
  return untimed;
}
