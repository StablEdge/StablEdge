// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { CODE_REF_ATTR, CONTEXT_REF_DATA_ATTR } from "../../components/Chat/chatInput";
import {
  THREAD_VIEW_ID_ATTR,
  insertIntoComposer,
  queueComposerInsert,
  threadIdOfNode,
  useComposerInsertTarget,
} from "./composerInsert";
import { composerRootOf } from "./composerRoots";

function mountTarget(threadId: string, initial = "") {
  const el = document.createElement("div");
  el.contentEditable = "true";
  el.textContent = initial;
  document.body.appendChild(el);
  const syncFromDom = vi.fn();
  const hook = renderHook(() => useComposerInsertTarget(threadId, { current: el }, syncFromDom));
  return { el, syncFromDom, hook };
}

describe("composerInsert", () => {
  it("把文字追加到对应对话的输入框，已有内容时先换行", () => {
    const { el, syncFromDom, hook } = mountTarget("t1", "已有");
    expect(insertIntoComposer("t1", "引用")).toBe(true);
    expect(el.textContent).toBe("已有\n引用");
    expect(syncFromDom).toHaveBeenCalledTimes(1);
    hook.unmount();
    el.remove();
  });

  it("空输入框不加换行；卸载后不再写入", () => {
    const { el, hook } = mountTarget("t2");
    insertIntoComposer("t2", "第一段");
    expect(el.textContent).toBe("第一段");
    hook.unmount();
    expect(insertIntoComposer("t2", "x")).toBe(false);
    expect(insertIntoComposer("missing", "x")).toBe(false);
    el.remove();
  });

  it("行范围引用落成与编辑器复制同款的引用块，后面留空格接着打字", () => {
    const { el, hook } = mountTarget("t4");
    const ref = {
      id: "ref-1",
      path: "docs/a.md",
      pathMode: "workspace_relative" as const,
      fileName: "a.md",
      startLine: 3,
      endLine: 5,
      text: "原文",
      truncated: false,
    };
    expect(
      insertIntoComposer("t4", [
        { kind: "codeRef", ref },
        { kind: "text", text: " 备注" },
      ]),
    ).toBe(true);
    const chip = el.querySelector(`[${CODE_REF_ATTR}]`);
    expect(chip?.textContent).toContain("a.md");
    expect(chip?.textContent).toContain("L3-L5");
    expect(el.lastChild?.textContent).toBe(" 备注");
    expect(insertIntoComposer("t4", [])).toBe(false);
    hook.unmount();
    el.remove();
  });

  it("对话引用落成输入框里的引用 chip", () => {
    const { el, hook } = mountTarget("t6");
    const ref = {
      id: "ref-2",
      kind: "conversation" as const,
      title: "排查登录",
      target: "thread-9",
    };
    expect(insertIntoComposer("t6", [{ kind: "contextRef", ref }])).toBe(true);
    expect(el.querySelector(`[${CONTEXT_REF_DATA_ATTR}]`)?.textContent).toContain("排查登录");
    hook.unmount();
    el.remove();
  });

  it("挂载期间登记输入框根节点，卸载后撤销", () => {
    const { el, hook } = mountTarget("t7");
    expect(composerRootOf("t7")).toBe(el);
    hook.unmount();
    expect(composerRootOf("t7")).toBeNull();
    el.remove();
  });

  it("输入框还没挂载时先排队，挂载后补写", () => {
    queueComposerInsert("t5", "引用");
    expect(insertIntoComposer("t5", "x")).toBe(false);

    const { el, hook } = mountTarget("t5");
    expect(el.textContent).toBe("引用");
    hook.unmount();
    el.remove();
  });

  it("由选区节点反查所在对话视图", () => {
    const view = document.createElement("div");
    view.setAttribute(THREAD_VIEW_ID_ATTR, "t3");
    const text = document.createTextNode("hello");
    view.appendChild(document.createElement("p")).appendChild(text);
    document.body.appendChild(view);
    expect(threadIdOfNode(text)).toBe("t3");
    expect(threadIdOfNode(document.body)).toBeNull();
    expect(threadIdOfNode(null)).toBeNull();
    view.remove();
  });
});
