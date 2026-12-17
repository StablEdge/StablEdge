// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useSideAskComposerReset } from "./useSideAskComposerReset";
import { resetSideAskForTests, useSideAskStore } from "./sideAsk";
import { EXCERPT_REF_ATTR } from "./excerptReference";

const THREAD = "thread-side-ask";

function mount(rawText: string) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editableRef = { current: el };
  const view = renderHook(({ text }) => useSideAskComposerReset(THREAD, editableRef, text), {
    initialProps: { text: rawText },
  });
  return { el, ...view };
}

function markSideAsk() {
  useSideAskStore.setState({ threadIds: { [THREAD]: true }, pending: {} });
}

function sideAskFlag(): boolean {
  return Boolean(useSideAskStore.getState().threadIds[THREAD]);
}

describe("useSideAskComposerReset", () => {
  beforeEach(() => {
    resetSideAskForTests();
    markSideAsk();
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
    resetSideAskForTests();
  });

  it("初次挂载、seed 还没写入 chip 时不清标记", () => {
    mount("");
    expect(sideAskFlag()).toBe(true);
  });

  it("chip 还在时保留标记", async () => {
    const { el } = mount("");
    await act(async () => {
      el.innerHTML = `<span ${EXCERPT_REF_ATTR}="ref"></span>`;
    });
    expect(sideAskFlag()).toBe(true);
  });

  it("chip 被删掉后清除标记，标题得以退回默认欢迎语", async () => {
    const { el } = mount("");
    await act(async () => {
      el.innerHTML = `<span ${EXCERPT_REF_ATTR}="ref"></span>`;
    });
    expect(sideAskFlag()).toBe(true);
    await act(async () => {
      el.innerHTML = "";
    });
    expect(sideAskFlag()).toBe(false);
  });

  it("文字内容被删空后同样清除标记", () => {
    const { rerender } = mount("请围绕这段文字展开");
    expect(sideAskFlag()).toBe(true);
    rerender({ text: "" });
    expect(sideAskFlag()).toBe(false);
  });

  it("输入框还有内容时不清标记", () => {
    mount("请围绕这段文字展开");
    expect(sideAskFlag()).toBe(true);
  });
});
