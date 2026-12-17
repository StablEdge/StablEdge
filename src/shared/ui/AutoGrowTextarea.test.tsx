/**
 * 自动长高文本框：高度按 scrollHeight 夹在 minRows / maxRows 之间，超出出滚动条；
 * 单行模式不允许换行符、Enter 提交；多行模式 Enter 换行、Ctrl/Cmd+Enter 提交。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { stripNewlines } from "./textareaFit";

/** jsdom 不排版：行高写在内联样式里，内容高度按每行 20px 模拟。 */
const LINE_PX = 20;
let scrollHeightSpy: PropertyDescriptor | undefined;

beforeEach(() => {
  scrollHeightSpy = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return this.value.split("\n").length * LINE_PX;
    },
  });
});

afterEach(() => {
  if (scrollHeightSpy) {
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", scrollHeightSpy);
  } else {
    delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>).scrollHeight;
  }
});

function Controlled(props: Partial<Parameters<typeof AutoGrowTextarea>[0]> & { initial?: string }) {
  const { initial = "", ...rest } = props;
  const [value, setValue] = useState(initial);
  return (
    <AutoGrowTextarea
      aria-label="box"
      style={{ lineHeight: `${LINE_PX}px`, padding: 0, borderWidth: 0 }}
      {...rest}
      value={value}
      onValueChange={setValue}
    />
  );
}

const box = () => screen.getByRole("textbox", { name: "box" }) as HTMLTextAreaElement;

describe("AutoGrowTextarea", () => {
  it("不足 minRows 时按 minRows 高，随内容长高", () => {
    render(<Controlled minRows={2} />);
    expect(box().style.height).toBe(`${2 * LINE_PX}px`);
    expect(box()).toHaveAttribute("rows", "2");

    fireEvent.change(box(), { target: { value: "a\nb\nc\nd" } });
    expect(box().style.height).toBe(`${4 * LINE_PX}px`);
    expect(box().style.overflowY).toBe("hidden");
  });

  it("超过 maxRows 后封顶并出滚动条", () => {
    render(<Controlled minRows={1} maxRows={3} initial={"1\n2\n3\n4\n5\n6"} />);
    expect(box().style.height).toBe(`${3 * LINE_PX}px`);
    expect(box().style.overflowY).toBe("auto");
  });

  it("不能拖动改尺寸，长内容自动折行", () => {
    render(<Controlled className="extra" />);
    expect(box()).toHaveClass("resize-none", "break-words", "extra");
  });

  it("单行模式：换行换成空格，Enter 触发 onSubmit 且不插入换行", () => {
    const onSubmit = vi.fn();
    render(<Controlled singleLine onSubmit={onSubmit} />);
    fireEvent.change(box(), { target: { value: "pwsh.exe\r\n-NoLogo\n-NoExit" } });
    expect(box()).toHaveValue("pwsh.exe -NoLogo -NoExit");

    const enter = fireEvent.keyDown(box(), { key: "Enter" });
    expect(enter).toBe(false);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(box()).toHaveAttribute("aria-multiline", "false");
  });

  it("单行模式：输入法组字时的回车不提交", () => {
    const onSubmit = vi.fn();
    render(<Controlled singleLine onSubmit={onSubmit} />);
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("多行模式：Enter 不提交，Ctrl+Enter 和 Cmd+Enter 提交", () => {
    const onSubmit = vi.fn();
    render(<Controlled onSubmit={onSubmit} />);
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("多行模式：Esc 不清空内容", () => {
    render(<Controlled initial="keep me" />);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box()).toHaveValue("keep me");
  });

  it("调用方的 onKeyDown 先执行，拦下后不再提交", () => {
    const onSubmit = vi.fn();
    render(
      <Controlled
        singleLine
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />,
    );
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("stripNewlines 处理各种换行", () => {
    expect(stripNewlines("a\r\nb\rc\nd")).toBe("a b c d");
  });
});
