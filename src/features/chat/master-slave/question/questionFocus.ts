/**
 * 按 id 定位问题卡：入口（如待确定新问题小窗）登记要定位的问题，卡片渲染出来后滚到可见并
 * 高亮 `QUESTION_FOCUS_HIGHLIGHT_MS`，到时自动熄灭。面板稍后才挂载也能命中：登记保留到熄灭。
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { QUESTION_FOCUS_HIGHLIGHT_MS } from "./constants";

interface QuestionFocusState {
  focusedId: string | null;
  /** 每次定位加一：同一张卡再次定位也会重新滚动。 */
  seq: number;
}

let focusTimer: ReturnType<typeof setTimeout> | null = null;

export const useQuestionFocusStore = create<QuestionFocusState>()(() => ({
  focusedId: null,
  seq: 0,
}));

export function requestQuestionFocus(questionId: string): void {
  if (focusTimer) clearTimeout(focusTimer);
  useQuestionFocusStore.setState((state) => ({ focusedId: questionId, seq: state.seq + 1 }));
  focusTimer = setTimeout(() => {
    focusTimer = null;
    useQuestionFocusStore.setState({ focusedId: null });
  }, QUESTION_FOCUS_HIGHLIGHT_MS);
}

/** 卡片用：是否正被定位；被定位时把卡片滚到可见（只滚最近的滚动容器）。 */
export function useQuestionCardFocus(questionId: string) {
  const ref = useRef<HTMLElement>(null);
  const focused = useQuestionFocusStore((s) => s.focusedId === questionId);
  const seq = useQuestionFocusStore((s) => (s.focusedId === questionId ? s.seq : 0));
  useEffect(() => {
    if (seq > 0) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [seq]);
  return { ref, focused };
}
