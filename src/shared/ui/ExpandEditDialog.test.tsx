/**
 * 「展开编辑」：右上角小按钮打开大弹窗；「确定」只把内容写回外层草稿，「取消」/ Esc 原样不动；
 * 底部显示字数或字节数 / 上限，超限变红；只读时只有「关闭」。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ExpandableTextarea } from "./ExpandableTextarea";
import { ExpandEditButton, TextLimitCount } from "./ExpandEditDialog";
import { measureText } from "./textLimit";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${Object.values(params).join("/")}` : key,
  }),
}));

function Draft({ onSave }: { onSave?: (value: string) => void }) {
  const [value, setValue] = useState("first line");
  return (
    <>
      <ExpandableTextarea
        aria-label="draft"
        value={value}
        onValueChange={setValue}
        onSubmit={() => onSave?.(value)}
        submitAction="save"
        expandTitle="编辑补充内容"
        limit={{ max: 20, unit: "chars" }}
        showCount
      />
      <output data-testid="draft">{value}</output>
    </>
  );
}

const openDialog = () => fireEvent.click(screen.getByRole("button", { name: "textInput.expand" }));
const dialogBox = () => screen.getByRole("textbox", { name: "编辑补充内容" });

describe("ExpandEditDialog", () => {
  it("确定：把弹窗里的内容写回外层草稿，不触发保存", () => {
    const onSave = vi.fn();
    render(<Draft onSave={onSave} />);
    openDialog();
    expect(dialogBox()).toHaveValue("first line");

    fireEvent.change(dialogBox(), { target: { value: "first line\nsecond line" } });
    fireEvent.click(screen.getByRole("button", { name: "action.confirm" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("draft").textContent).toBe("first line\nsecond line");
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveValue("first line\nsecond line");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("取消与 Esc 都不改外层草稿", () => {
    render(<Draft />);
    openDialog();
    fireEvent.change(dialogBox(), { target: { value: "changed" } });
    // 标题栏的 ✕ 也叫「取消」（closeLabel），这里点底部带文字的那个。
    fireEvent.click(screen.getByText("action.cancel"));
    expect(screen.getByTestId("draft").textContent).toBe("first line");

    openDialog();
    fireEvent.change(dialogBox(), { target: { value: "changed again" } });
    fireEvent.keyDown(dialogBox(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("draft").textContent).toBe("first line");
  });

  it("Ctrl+Enter 在弹窗里等于确定，不冒到外层框触发保存", () => {
    const onSave = vi.fn();
    render(<Draft onSave={onSave} />);
    openDialog();
    fireEvent.change(dialogBox(), { target: { value: "via shortcut" } });
    fireEvent.keyDown(dialogBox(), { key: "Enter", ctrlKey: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("draft").textContent).toBe("via shortcut");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("外层框 Ctrl+Enter 执行主操作，下方有按键提示和计数", () => {
    const onSave = vi.fn();
    render(<Draft onSave={onSave} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "draft" }), {
      key: "Enter",
      ctrlKey: true,
    });
    expect(onSave).toHaveBeenCalledWith("first line");
    expect(screen.getByText("textInput.hint.save")).toBeInTheDocument();
    expect(screen.getByTestId("text-limit-count").textContent).toBe("textInput.countChars:10/20");
  });

  it("弹窗底部计数随输入变化，超限变红", () => {
    render(<Draft />);
    openDialog();
    fireEvent.change(dialogBox(), { target: { value: "x".repeat(21) } });
    const counts = screen.getAllByTestId("text-limit-count");
    const inDialog = counts[counts.length - 1];
    expect(inDialog.textContent).toBe("textInput.countChars:21/20");
    expect(inDialog).toHaveClass("text-danger");
  });

  it("只读：弹窗只能看，只有关闭", () => {
    const onApply = vi.fn();
    render(<ExpandEditButton value="AGENTS" title="agent.md" readOnly onApply={onApply} />);
    openDialog();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "agent.md" })).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "action.confirm" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "textInput.close" }));
    expect(onApply).not.toHaveBeenCalled();
  });

  it("字节计数按 UTF-8", () => {
    expect(measureText("中a", "bytes")).toBe(4);
    expect(measureText("中a😀", "chars")).toBe(3);
    render(<TextLimitCount value="中文" limit={{ max: 5, unit: "bytes" }} />);
    expect(screen.getByTestId("text-limit-count").textContent).toBe("textInput.countBytes:6/5");
  });
});
