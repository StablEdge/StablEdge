/**
 * 包裹悬停卡的开合状态机：气泡里的 `ChatChip` 与输入框的事件委托共用一份。
 *
 * - 指针在包裹上停 {@link CHIP_HOVER_OPEN_DELAY_MS} 弹出；离开包裹后留
 *   {@link CHIP_HOVER_CLOSE_DELAY_MS} 的空档，指针移进卡片就不收；
 * - 单击包裹立即弹出并「钉住」：之后指针离开也不收，点别处 / Esc / 失焦才收；
 * - 卸载时清掉在途计时器。
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** 指针停留多久弹出悬停卡（UIUX 稿第 3 节）。 */
export const CHIP_HOVER_OPEN_DELAY_MS = 300;
/** 指针离开包裹后等多久再收起：给指针从包裹移到卡片上的时间。 */
export const CHIP_HOVER_CLOSE_DELAY_MS = 160;

export interface ChipHoverCard {
  /** 卡片当前锚定的包裹；null = 卡片收着。 */
  anchor: HTMLElement | null;
  /** 指针进入包裹（输入框里换到另一个包裹时也调它）。 */
  hoverEnter: (chip: HTMLElement) => void;
  /** 指针离开包裹或卡片。 */
  hoverLeave: () => void;
  /** 指针进入卡片：取消等待中的收起。 */
  holdOpen: () => void;
  /** 单击：立即弹出并钉住。 */
  pin: (chip: HTMLElement) => void;
  close: () => void;
}

export function useChipHoverCard(): ChipHoverCard {
  const [anchor, setAnchorState] = useState<HTMLElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const setAnchor = useCallback((next: HTMLElement | null) => {
    anchorRef.current = next;
    setAnchorState(next);
  }, []);
  const pinnedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const close = useCallback(() => {
    clearTimer();
    pinnedRef.current = false;
    setAnchor(null);
  }, [clearTimer, setAnchor]);

  const hoverEnter = useCallback(
    (chip: HTMLElement) => {
      clearTimer();
      if (anchorRef.current === chip) return;
      // 已经开着别的卡：先收起，再按延迟弹出新的。
      if (anchorRef.current) {
        pinnedRef.current = false;
        setAnchor(null);
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setAnchor(chip);
      }, CHIP_HOVER_OPEN_DELAY_MS);
    },
    [clearTimer, setAnchor],
  );

  const hoverLeave = useCallback(() => {
    clearTimer();
    if (pinnedRef.current) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (!pinnedRef.current) setAnchor(null);
    }, CHIP_HOVER_CLOSE_DELAY_MS);
  }, [clearTimer, setAnchor]);

  const pin = useCallback(
    (chip: HTMLElement) => {
      clearTimer();
      pinnedRef.current = true;
      setAnchor(chip);
    },
    [clearTimer, setAnchor],
  );

  return { anchor, hoverEnter, hoverLeave, holdOpen: clearTimer, pin, close };
}
