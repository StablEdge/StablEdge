import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";

export interface Headline {
  prefix: string;
  /** 渐变高亮的结尾部分。 */
  suffix: string;
}

const STEP_MS = 45;

export interface TypewriterOptions {
  /**
   * 挂载时从空串开始逐字打出目标整句（新建对话页，落地说明 6.4）。
   * 减少动画时首帧就是整句。不传时挂载即显示 `initial` 整句，只有换标题才动。
   */
  typeOnMount?: boolean;
}

/**
 * 标题切换时先逐字删到与新标题的公共前缀，再逐字打出新标题。
 * `prefixLength` 跟着当前正在显示的那条标题走，删除阶段仍按旧标题划分高亮。
 */
export function useTypewriterHeadline(
  target: Headline,
  initial: Headline,
  options?: TypewriterOptions,
): { text: string; prefixLength: number; typing: boolean } {
  const full = target.prefix + target.suffix;
  const targetPrefixLength = target.prefix.length;
  const [state, setState] = useState(() =>
    options?.typeOnMount
      ? // 空串是任何整句的前缀，下面的定时器会直接从第一个字开始打。
        { text: prefersReducedMotion() ? full : "", prefixLength: targetPrefixLength }
      : { text: initial.prefix + initial.suffix, prefixLength: initial.prefix.length },
  );

  useEffect(() => {
    if (prefersReducedMotion()) {
      setState({ text: full, prefixLength: targetPrefixLength });
      return;
    }
    const timer = window.setInterval(() => {
      setState((current) => {
        if (current.text === full) {
          window.clearInterval(timer);
          return current.prefixLength === targetPrefixLength
            ? current
            : { text: full, prefixLength: targetPrefixLength };
        }
        if (!full.startsWith(current.text)) {
          return { ...current, text: current.text.slice(0, -1) };
        }
        return {
          text: full.slice(0, current.text.length + 1),
          prefixLength: targetPrefixLength,
        };
      });
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, [full, targetPrefixLength]);

  return { ...state, typing: state.text !== full };
}
