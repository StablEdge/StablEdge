/**
 * 导航跳转后的高亮锁：点了哪条，高亮就停在哪条，直到用户自己把视口滚走。
 *
 * 只按滚动位置推算当前项时，有两种情况会对不准：目标在对话末尾附近，scrollTop 被钳在底部，
 * 目标顶边到不了视口顶，推算出来的是它上面那条；待定位期间（补页、移窗）视口还停在原处，
 * 推算出来的是原来那条。锁在点击时记下目标，落定后再记目标轮次相对视口顶的位置：位置没变
 * （上方插入历史由 PrependScrollAnchor 补偿后也不变）就保持锁定的那条；用户滚走、目标被裁出
 * 窗口或跳转被取消，就解锁、回到按滚动位置推算。
 */
import { useMemo } from "react";
import { findRound } from "./jumpTarget";

/** 落定后目标轮次的位置偏差不超过这么多像素仍视为没滚走（亚像素取整、锚定补偿的取整误差）。 */
export const NAV_ACTIVE_LOCK_SLOP_PX = 4;

interface LockState {
  /** 每次锁定递增：旧跳转的收尾不误解新跳转的锁（哪怕目标是同一条）。 */
  token: number;
  turnId: string;
  /** 目标轮次顶边相对滚动容器顶边的位置；null 表示还没落定。 */
  offset: number | null;
}

export interface JumpActiveLock {
  /** 点击跳转时锁定目标问题，返回这次锁定的凭据。 */
  lock: (turnId: string) => number;
  /** 定位落定：记下目标轮次此刻相对视口顶的位置。 */
  pin: (scrollBox: HTMLElement | null, round: HTMLElement) => void;
  /** 跳转没落定就结束（取消、超时、被顶替）时解锁并返回 true；已落定或已换目标的锁不动。 */
  dropUnpinned: (token: number) => boolean;
  clear: () => void;
  /**
   * 锁仍成立时返回锁定问题的序号；不成立（没有锁、目标已不在列表或窗口里、视口被滚走）时
   * 解锁并返回 null，由调用方按滚动位置推算。
   */
  resolve: (
    scrollBox: HTMLElement,
    content: HTMLElement,
    indexOf: ReadonlyMap<string, number>,
  ) => number | null;
}

function offsetOf(scrollBox: HTMLElement, round: HTMLElement): number {
  return round.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top;
}

export function createJumpActiveLock(): JumpActiveLock {
  let state: LockState | null = null;
  let nextToken = 0;
  return {
    lock(turnId) {
      nextToken += 1;
      state = { token: nextToken, turnId, offset: null };
      return nextToken;
    },
    pin(scrollBox, round) {
      if (!state || round.dataset.roundId !== state.turnId) return;
      state = { ...state, offset: scrollBox ? offsetOf(scrollBox, round) : null };
    },
    dropUnpinned(token) {
      if (!state || state.token !== token || state.offset !== null) return false;
      state = null;
      return true;
    },
    clear() {
      state = null;
    },
    resolve(scrollBox, content, indexOf) {
      if (!state) return null;
      const idx = indexOf.get(state.turnId);
      if (idx === undefined) {
        state = null;
        return null;
      }
      if (state.offset === null) return idx;
      const round = findRound(content, state.turnId);
      if (!round || Math.abs(offsetOf(scrollBox, round) - state.offset) > NAV_ACTIVE_LOCK_SLOP_PX) {
        state = null;
        return null;
      }
      return idx;
    },
  };
}

/** 组件生命周期内恒定的高亮锁（纯闭包状态，不触发渲染）。 */
export function useJumpActiveLock(): JumpActiveLock {
  return useMemo(createJumpActiveLock, []);
}
