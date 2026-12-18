import { createContext, useContext, useState } from "react";

/**
 * 所在轮次是否保持流式布局（含结束时正在回看、暂缓折叠）。只用于思考 / 探索预览保持展开，
 * 不代替工具或文字的实际流式状态。不在轮次里渲染时默认 false。
 */
export const TurnStreamingContext = createContext(false);

export function useTurnStreaming(): boolean {
  return useContext(TurnStreamingContext);
}

/**
 * 流式中「只开不收」：`active` 一旦为真，这一轮还在流式就一直保持打开，轮次结束才放开。
 *
 * 最新一轮在流式时贴底跟随，任何块因状态切换（思考结束、探索换步、等待提示消失）收起
 * 都会让整轮变矮：浏览器把 scrollTop 夹回底部、上方内容整体下滑，下一段内容再把它顶回去，
 * 就是贴底时的「上下跳」。所以流式中高度只能随内容增长，收起统一留到轮次结束——
 * 那时执行过程本来就要收进大折叠。
 */
export function useHeldWhileStreaming(active: boolean, streaming: boolean): boolean {
  const [held, setHeld] = useState(active && streaming);
  // 渲染期间按输入调整状态（React 推荐写法），不经 effect，避免先收后开闪一帧。
  if (active && streaming && !held) setHeld(true);
  if (!streaming && held) setHeld(false);
  return active || (streaming && held);
}
