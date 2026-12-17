/**
 * 问题导航跳转期间暂停会改动上方内容的自动行为：历史哨兵（补页 / 放回窗口上方的轮次）与渲染
 * 窗口的空闲裁剪。两者都会在目标上方增删轮次：落位前插入会让待定位的落点一直不稳，空闲裁剪
 * 还可能把刚移进窗口、尚在视口外的目标裁掉。从点击开始暂停，到交还自动贴底持有时恢复
 * （落定后的 scrollend 或兜底时长、取消、超时、被新跳转顶替都会走交还）。
 */
import { useCallback, useRef, useState } from "react";

export interface JumpPause {
  /** 跳转进行中：调用方据此停掉历史哨兵。 */
  jumping: boolean;
  /** 开始一次跳转，返回包好「结束暂停」的交还函数（可重复调用）。 */
  begin: (handBack: () => void) => () => void;
}

/** `trimPauseRef` 来自 useRoundWindow：渲染窗口在导航之前创建，只能经 ref 通知它暂停裁剪。 */
export function useJumpPause(trimPauseRef?: React.RefObject<boolean>): JumpPause {
  const [jumping, setJumping] = useState(false);
  const pauseRef = useRef(trimPauseRef);
  pauseRef.current = trimPauseRef;

  const begin = useCallback((handBack: () => void) => {
    const mark = (value: boolean) => {
      const trimPause = pauseRef.current;
      if (trimPause) trimPause.current = value;
      setJumping(value);
    };
    mark(true);
    return () => {
      handBack();
      mark(false);
    };
  }, []);

  return { jumping, begin };
}
