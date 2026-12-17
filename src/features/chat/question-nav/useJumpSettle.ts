import { useCallback, useEffect, useMemo, useRef } from "react";

/** 跳到未挂载的问题最多等这么久就撤掉加载层（补页失败或目标不在记录里时不能一直转）。 */
export const NAV_JUMP_SETTLE_TIMEOUT_MS = 10_000;

export interface JumpSettle {
  /** 发起一次要等补页的跳转；返回的 Promise 在定位完成、被顶替、取消、超时或卸载时兑现。 */
  begin: (request: () => void) => Promise<void>;
  /** 立即兑现并撤掉加载层：定位已落定，或用户自己滚动 / 新发送取消了待定位。 */
  settle: () => void;
}

interface PendingSettle {
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
  /** 请求还没发出时撤销它（被新跳转顶替或卸载）。 */
  cancelRequest: () => void;
}

/**
 * 导航跳到尚未挂载的问题时要等补页、挂载再定位，这段时间主线程会忙一阵：
 * `begin` 返回的 Promise 在 useQuestionNav 定位完成（`pendingTurnIdRef` 被清空）后兑现，
 * 导航据此显示加载层。被新的跳转顶替、超时或卸载时也兑现，加载层不会残留。
 *
 * 补页请求推到加载层画出来之后（隔两帧，第二帧在第一次绘制之后）再发：同步发出会和加载层落在同一次提交里，
 * 卡顿结束前加载层根本画不出来。
 * useQuestionNav 的定位回调排在同一帧、但登记在本 effect 之后，所以这里隔一帧再检查。
 * 超时还要清掉待定位：否则目标日后被滚动挂上时，会把用户从正在看的地方突然拉走。
 */
export function useJumpSettle(
  pendingTurnIdRef: React.RefObject<string | null>,
  renderedTurns: unknown,
): JumpSettle {
  const pendingRef = useRef<PendingSettle | null>(null);

  const settle = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    clearTimeout(pending.timer);
    pending.cancelRequest();
    pending.resolve();
  }, []);

  const begin = useCallback(
    (request: () => void) => {
      settle();
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(request);
      });
      return new Promise<void>((resolve) => {
        pendingRef.current = {
          resolve,
          timer: setTimeout(() => {
            pendingTurnIdRef.current = null;
            settle();
          }, NAV_JUMP_SETTLE_TIMEOUT_MS),
          cancelRequest: () => cancelAnimationFrame(frame),
        };
      });
    },
    [pendingTurnIdRef, settle],
  );

  useEffect(() => {
    if (!pendingRef.current) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (pendingTurnIdRef.current === null) settle();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingTurnIdRef, renderedTurns, settle]);

  useEffect(() => {
    return () => settle();
  }, [settle]);

  return useMemo(() => ({ begin, settle }), [begin, settle]);
}
