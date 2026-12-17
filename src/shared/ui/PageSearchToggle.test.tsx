import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { PageSearchToggle } from "./PageSearchToggle";

function Harness({ initial = "", onChange }: { initial?: string; onChange?: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <PageSearchToggle
      value={value}
      label="search"
      closeLabel="close"
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("PageSearchToggle", () => {
  it("平时只有放大镜，点开出输入框并聚焦；空着失焦就收回", () => {
    render(<Harness />);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "search" }));
    const input = screen.getByRole("textbox", { name: "search" });
    expect(document.activeElement).toBe(input);
    fireEvent.blur(input);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("有关键词时失焦不收回；点 × 清空并收回", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "search" }));
    const input = screen.getByRole("textbox", { name: "search" });
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.blur(input);
    expect(screen.getByRole("textbox")).toHaveValue("abc");
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("外部已有关键词（如切回页面）时直接展开显示", () => {
    render(<Harness initial="kept" />);
    expect(screen.getByRole("textbox")).toHaveValue("kept");
  });
});
