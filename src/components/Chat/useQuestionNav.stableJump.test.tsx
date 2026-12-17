// @vitest-environment jsdom
/**
 * 问题导航 memo 的前提：useQuestionNav 交给导航的跳转函数引用恒定。ChatThreadView 的
 * 聚焦回调随轮次换新，若跳转函数跟着换新，ChatQuestionNav 的 memo 在流式输出时形同虚设。
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";
import { useQuestionNav, type UserQuestionAnchor } from "./useQuestionNav";

const TURNS: RenderTurn[] = [];
const FIRST: UserQuestionAnchor[] = [
  { turnId: "u1", content: "第一问" },
  { turnId: "u2", content: "第二问" },
];
const SECOND: UserQuestionAnchor[] = [
  { turnId: "u1", content: "第一问" },
  { turnId: "u3", content: "新问题" },
];

interface HookProps {
  questions: UserQuestionAnchor[];
  onRequestQuestionFocus: (question: UserQuestionAnchor | null) => void;
  onBeforeNavigate: () => void;
}

function renderNavHook(initialProps: HookProps) {
  // 内容区里没有已挂载的轮次：跳转走「请求聚焦」分支，正好暴露它用的是哪一份问题和回调。
  const contentRef = { current: document.createElement("div") };
  const scrollContainerRef = { current: null };
  return renderHook(
    (props: HookProps) =>
      useQuestionNav({
        turns: TURNS,
        questionAnchors: props.questions,
        scrollContainerRef,
        contentRef,
        onRequestQuestionFocus: props.onRequestQuestionFocus,
        onBeforeNavigate: props.onBeforeNavigate,
      }),
    { initialProps },
  );
}

describe("useQuestionNav 跳转函数", () => {
  it("回调与问题列表换新时引用不变，调用时用的是最新的问题与回调", async () => {
    const first = { onRequestQuestionFocus: vi.fn(), onBeforeNavigate: vi.fn() };
    const { result, rerender } = renderNavHook({ questions: FIRST, ...first });
    const jump = result.current.scrollToQuestion;

    const next = { onRequestQuestionFocus: vi.fn(), onBeforeNavigate: vi.fn() };
    rerender({ questions: FIRST, ...next });
    expect(result.current.scrollToQuestion).toBe(jump);

    rerender({ questions: SECOND, ...next });
    expect(result.current.questions).toBe(SECOND);
    expect(result.current.scrollToQuestion).toBe(jump);

    void result.current.scrollToQuestion(1);
    expect(next.onBeforeNavigate).toHaveBeenCalledTimes(1);
    // 补页请求等加载层画出来才发（useJumpSettle）。
    await vi.waitFor(() => expect(next.onRequestQuestionFocus).toHaveBeenCalledWith(SECOND[1]));
    expect(first.onBeforeNavigate).not.toHaveBeenCalled();
    expect(first.onRequestQuestionFocus).not.toHaveBeenCalled();
  });
});
