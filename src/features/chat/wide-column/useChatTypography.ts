import { useLayoutEffect, type RefObject } from "react";
import { useThemeStore } from "../../../stores/themeStore";
import {
  CHAT_FONT_FAMILY_DEFAULT,
  type ChatFontFamilyMode,
} from "../../../shared/theme/chatLayout";
import { cssFontStack } from "../../../stores/typeScale";
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import { CHAT_FONT_FAMILY_ATTR, CHAT_FONT_FAMILY_VAR, CHAT_FONT_STACKS } from "./constants";

/** 列表所在的对话视图根节点；列表单独渲染（测试、构建器）时为 null，什么都不写。 */
export function findThreadViewRoot(column: HTMLElement | null): HTMLElement | null {
  return column?.closest<HTMLElement>(`[${THREAD_VIEW_ACTIVE_ATTR}]`) ?? null;
}

/** 对话字体覆盖的字体栈；「系统默认」跟随显示设置，不覆盖。 */
export function chatFontFamilyStack(mode: ChatFontFamilyMode): string | null {
  return mode === CHAT_FONT_FAMILY_DEFAULT ? null : cssFontStack(CHAT_FONT_STACKS[mode]);
}

/**
 * 把对话字体写到对话视图根节点上（变量 + 属性），index.css 只在带属性的根节点子树里
 * 替换 font-family：不碰 `<html>`，其他界面不受影响。字号就是全局字号，不在这里覆盖。
 * 返回值拼进轮次高度缓存的 key：全局字号、对话字体一变，离屏轮次的实测高度都要作废。
 */
export function useChatTypography(columnRef: RefObject<HTMLElement | null>): string {
  const fontSize = useThemeStore((s) => s.fontSize);
  const fontFamily = useThemeStore((s) => s.chatFontFamily);

  useLayoutEffect(() => {
    const root = findThreadViewRoot(columnRef.current);
    const stack = chatFontFamilyStack(fontFamily);
    if (!root || !stack) return;
    root.style.setProperty(CHAT_FONT_FAMILY_VAR, stack);
    root.setAttribute(CHAT_FONT_FAMILY_ATTR, fontFamily);
    return () => {
      root.style.removeProperty(CHAT_FONT_FAMILY_VAR);
      root.removeAttribute(CHAT_FONT_FAMILY_ATTR);
    };
  }, [columnRef, fontFamily]);

  return `${fontSize}|${fontFamily}`;
}
