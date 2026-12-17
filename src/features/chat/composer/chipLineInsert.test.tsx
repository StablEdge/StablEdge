/** 插入 chip / 追加内容不凭空多出空行：所有插入入口都不能让末尾那个 `<br>` 变成真换行。 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  insertChipAtCaret,
  insertNodesAtCaret,
} from "../../../components/Chat/chatInput/caretInsert";
import { insertIntoComposer, useComposerInsertTarget } from "../composerInsert";
import { fillComposerWithText } from "../composerFill";
import { br, caretAt, chip, editable, plain } from "./chipCaretTestUtils";

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

function breakCount(el: HTMLElement): number {
  return el.querySelectorAll("br").length;
}

function newlineCount(el: HTMLElement): number {
  return (el.textContent ?? "").split("\n").length - 1;
}

describe("insertChipAtCaret / insertNodesAtCaret 不产生空行", () => {
  it("删空后只剩占位 <br>：插入 chip 后 chip 在第一行，上方没有空行", () => {
    const el = editable(br());
    caretAt(el, 0);
    insertChipAtCaret(el, chip());
    expect(breakCount(el)).toBe(0);
    expect(plain(el)).toBe("[C] ");
  });

  it("没有光标时追加到末尾，同样先去掉占位 <br>", () => {
    const el = editable(br());
    insertChipAtCaret(el, chip());
    expect(plain(el)).toBe("[C] ");

    const nodes = editable("ab", br());
    insertNodesAtCaret(nodes, [chip()]);
    expect(plain(nodes)).toBe("ab[C]");
  });

  it("行首、行中、行尾插入：<br> 与 \\n 的个数都不增加", () => {
    const head = editable("ab", br(), "cd");
    caretAt(head.lastChild!, 0);
    insertChipAtCaret(head, chip());
    expect(breakCount(head)).toBe(1);
    expect(plain(head)).toBe("ab<br>[C] cd");

    const middle = editable("ab\ncd");
    caretAt(middle.firstChild!, 4);
    insertChipAtCaret(middle, chip());
    expect(newlineCount(middle)).toBe(1);
    expect(breakCount(middle)).toBe(0);

    const tail = editable("ab", br(), br());
    caretAt(tail, 2);
    insertChipAtCaret(tail, chip());
    expect(breakCount(tail)).toBe(2);
    expect(plain(tail)).toBe("ab<br>[C] <br>");
  });

  it("光标在编辑区最末尾（末尾 <br> 之后）时先去掉它再插", () => {
    const el = editable("ab", br());
    caretAt(el, 2);
    insertChipAtCaret(el, chip());
    expect(breakCount(el)).toBe(0);
    expect(plain(el)).toBe("ab[C] ");
  });
});

function mountTarget(threadId: string, ...children: (Node | string)[]) {
  const el = editable(...children);
  const hook = renderHook(() => useComposerInsertTarget(threadId, { current: el }, vi.fn()));
  return { el, hook };
}

describe("追加到输入框末尾（引用 / 复制到对话框）不产生空行", () => {
  it("只剩占位 <br> 的空输入框：直接写入，没有换行", () => {
    const { el, hook } = mountTarget("line-1", br());
    insertIntoComposer("line-1", "引用");
    expect(breakCount(el)).toBe(0);
    expect(el.textContent).toBe("引用");
    hook.unmount();
  });

  it("已有内容以占位 <br> 结尾：去掉它后只补一个换行", () => {
    const { el, hook } = mountTarget("line-2", "已有", br());
    insertIntoComposer("line-2", "引用");
    expect(breakCount(el)).toBe(0);
    expect(el.textContent).toBe("已有\n引用");
    hook.unmount();
  });

  it("已有内容以 \\n 结尾：不再补换行", () => {
    const { el, hook } = mountTarget("line-3", "已有\n");
    insertIntoComposer("line-3", "引用");
    expect(el.textContent).toBe("已有\n引用");
    hook.unmount();
  });

  it("已有内容以 chip 结尾：补一个换行再追加", () => {
    const { el, hook } = mountTarget("line-4", "已有", chip());
    insertIntoComposer("line-4", "引用");
    expect(newlineCount(el)).toBe(1);
    expect(plain(el)).toBe("已有[C]\n引用");
    hook.unmount();
  });
});

describe("撤回回填接在草稿后面不产生空行", () => {
  it("草稿以占位 <br> 结尾：去掉后补一个换行", () => {
    const el = editable("草稿", br());
    fillComposerWithText(el, "撤回");
    expect(breakCount(el)).toBe(0);
    expect(el.textContent).toBe("草稿\n撤回");
  });
});
