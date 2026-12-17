import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

import { BlockEditor } from "./BlockEditor";

const SOURCE = "### 章节\n\n正文 **粗体** 与 `代码`\n\n- 甲\n- 乙\n";
/** 正文里不允许由编辑器产生的 1、2 级标题行。 */
const RESERVED_HEADING_RE = /^#{1,2}\s/m;

function editables(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".kb-editable"));
}

function typeInto(el: HTMLElement, text: string) {
  el.textContent = text;
  fireEvent.input(el);
}

describe("BlockEditor", () => {
  it("显示排好版的内容，不出现 Markdown 符号；只打开不触发保存", () => {
    const onChange = vi.fn();
    render(<BlockEditor initialMarkdown={SOURCE} resetKey="doc-1" onChange={onChange} />);
    const text = screen.getByTestId("kb-block-editor").textContent ?? "";
    expect(text).toContain("章节");
    expect(text).toContain("粗体");
    expect(text).not.toMatch(/#|\*\*|`/);
    expect(document.querySelector("h3")?.textContent).toBe("章节");
    expect(document.querySelector("strong")?.textContent).toBe("粗体");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("用户输入的 # 被转义，不会变成 1、2 级标题", () => {
    const onChange = vi.fn();
    render(<BlockEditor initialMarkdown={SOURCE} resetKey="doc-1" onChange={onChange} />);
    const paragraph = editables()[1];
    typeInto(paragraph, "# 不是标题");
    const saved = onChange.mock.calls.at(-1)?.[0] as string;
    expect(saved).not.toMatch(RESERVED_HEADING_RE);
    expect(saved).toContain("\\# 不是标题");
    expect(saved.startsWith("### 章节\n\n")).toBe(true);
  });

  it("工具栏只能设成三级及以下标题", () => {
    const onChange = vi.fn();
    render(<BlockEditor initialMarkdown={SOURCE} resetKey="doc-1" onChange={onChange} />);
    fireEvent.focusIn(editables()[1]);
    const select = screen.getByLabelText("text.editor.blockStyle") as HTMLSelectElement;
    const values = Array.from(select.options).map((option) => option.value);
    expect(values).not.toContain("h1");
    expect(values).not.toContain("h2");
    fireEvent.change(select, { target: { value: "h4" } });
    const saved = onChange.mock.calls.at(-1)?.[0] as string;
    expect(saved).toMatch(/^#### 正文/m);
    expect(saved).not.toMatch(RESERVED_HEADING_RE);
  });

  it("Ctrl+Z 撤销后与原文逐字节一致，Ctrl+Shift+Z 重做", () => {
    const onChange = vi.fn();
    render(<BlockEditor initialMarkdown={SOURCE} resetKey="doc-1" onChange={onChange} />);
    const paragraph = editables()[1];
    typeInto(paragraph, "改过");
    typeInto(paragraph, "改过两次");
    fireEvent.keyDown(paragraph, { key: "z", ctrlKey: true });
    expect(onChange.mock.calls.at(-1)?.[0]).toBe(SOURCE);
    expect(editables()[1].textContent).toBe("正文 粗体 与 代码");
    fireEvent.keyDown(editables()[1], { key: "z", ctrlKey: true, shiftKey: true });
    expect(onChange.mock.calls.at(-1)?.[0]).toContain("改过两次");
  });

  it("空文档给出一个可输入的段落，且不触发保存；切换文档后重新载入", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <BlockEditor initialMarkdown="" resetKey="a" onChange={onChange} />,
    );
    expect(editables()).toHaveLength(1);
    rerender(<BlockEditor initialMarkdown={"#### 新文档\n"} resetKey="b" onChange={onChange} />);
    expect(document.querySelector("h4")?.textContent).toBe("新文档");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("不认识的语法整块只读，写回时原样保留", () => {
    const source = "| a | b |\n| - | - |\n| 1 | 2 |\n\n正文\n";
    const onChange = vi.fn();
    render(<BlockEditor initialMarkdown={source} resetKey="t" onChange={onChange} />);
    expect(editables()).toHaveLength(1);
    typeInto(editables()[0], "新正文");
    expect(onChange.mock.calls.at(-1)?.[0]).toBe("| a | b |\n| - | - |\n| 1 | 2 |\n\n新正文\n");
  });
});
