/**
 * 逐条编辑列表：Enter 添加、粘贴多行拆条去重、到上限停加、点一下就地编辑（Enter 确认 /
 * Esc 取消 / 删空即删除）、校验就地标红；chips 变体逗号拆分、空框退格删最后一个、失焦提交。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ListEditor, type ListEditorProps } from "./ListEditor";
import {
  entriesFromText,
  entriesToText,
  hasMultipleEntries,
  mergeEntries,
  splitEntries,
} from "./listEditorItems";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${Object.values(params).join("/")}` : key,
  }),
}));

type HarnessProps = Omit<ListEditorProps, "value" | "onChange"> & {
  initial?: string[];
  onChangeSpy?: (next: string[]) => void;
};

function Harness({ initial = [], onChangeSpy, ...props }: HarnessProps) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <>
      <ListEditor
        ariaLabel="rules"
        {...props}
        value={value}
        onChange={(next) => {
          onChangeSpy?.(next);
          setValue(next);
        }}
      />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}

const input = () => screen.getByRole("textbox", { name: "rules" });
const current = () => JSON.parse(screen.getByTestId("value").textContent ?? "[]") as string[];
const typeAndEnter = (text: string) => {
  fireEvent.change(input(), { target: { value: text } });
  fireEvent.keyDown(input(), { key: "Enter" });
};
const paste = (text: string) =>
  fireEvent.paste(input(), { clipboardData: { getData: () => text } });

describe("listEditorItems", () => {
  it("按换行和额外分隔符拆条，去空白去空行", () => {
    expect(splitEntries(" a \n\n b\r\nc ")).toEqual(["a", "b", "c"]);
    expect(splitEntries("x, y，z", /[,，]/)).toEqual(["x", "y", "z"]);
    expect(hasMultipleEntries("one")).toBe(false);
    expect(hasMultipleEntries("one\ntwo")).toBe(true);
    expect(hasMultipleEntries("a,b", /,/)).toBe(true);
  });

  it("合并时跳过重复、超过上限的计数", () => {
    expect(mergeEntries(["a"], ["a", "b", "b", "c"], 2)).toEqual({
      next: ["a", "b"],
      duplicates: ["a", "b"],
      overflow: 1,
    });
  });

  it("文本 ⇄ 条目：读入去空行去重，写出一行一条", () => {
    expect(entriesFromText("a\n\na\nb\n")).toEqual(["a", "b"]);
    expect(entriesToText(["a", "b"])).toBe("a\nb");
  });
});

describe("ListEditor（list）", () => {
  it("Enter 添加一条并清空输入框，「添加」按钮同样可用", () => {
    render(<Harness />);
    typeAndEnter("  target/**  ");
    expect(current()).toEqual(["target/**"]);
    expect(input()).toHaveValue("");
    expect(screen.getByText("target/**")).toBeInTheDocument();

    fireEvent.change(input(), { target: { value: "dist/" } });
    fireEvent.click(screen.getByRole("button", { name: "listEditor.add" }));
    expect(current()).toEqual(["target/**", "dist/"]);
  });

  it("粘贴多行拆成多条，去掉空行和重复", () => {
    render(<Harness initial={["a"]} />);
    paste("a\n\nb\nc\nb\n");
    expect(current()).toEqual(["a", "b", "c"]);
    expect(screen.getAllByTestId("list-editor-item")).toHaveLength(3);
    expect(screen.getByText("listEditor.duplicate:a")).toBeInTheDocument();
  });

  it("重复条目不加入并提示", () => {
    const spy = vi.fn();
    render(<Harness initial={["a"]} onChangeSpy={spy} />);
    typeAndEnter("a");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByText("listEditor.duplicate:a")).toBeInTheDocument();
  });

  it("显示条数 / 上限，到上限后输入框禁用", () => {
    render(<Harness initial={["a"]} max={2} />);
    expect(screen.getByTestId("list-editor-count").textContent).toBe("listEditor.count:1/2");
    typeAndEnter("b");
    expect(screen.getByTestId("list-editor-count").textContent).toBe("listEditor.count:2/2");
    expect(input()).toBeDisabled();
    expect(input()).toHaveAttribute("placeholder", "listEditor.full:2");
  });

  it("粘贴超过上限：加满为止并提示", () => {
    render(<Harness max={2} />);
    paste("a\nb\nc");
    expect(current()).toEqual(["a", "b"]);
    expect(screen.getByText("listEditor.full:2")).toBeInTheDocument();
  });

  it("点一下就地编辑：Enter 确认，Esc 取消", () => {
    render(<Harness initial={["a", "b"]} />);
    fireEvent.click(screen.getByRole("button", { name: "listEditor.edit:a" }));
    const editor = screen.getByRole("textbox", { name: "listEditor.edit:a" });
    fireEvent.change(editor, { target: { value: "a2" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(current()).toEqual(["a2", "b"]);

    fireEvent.click(screen.getByRole("button", { name: "listEditor.edit:b" }));
    const second = screen.getByRole("textbox", { name: "listEditor.edit:b" });
    fireEvent.change(second, { target: { value: "changed" } });
    fireEvent.keyDown(second, { key: "Escape" });
    expect(current()).toEqual(["a2", "b"]);
    expect(screen.queryByRole("textbox", { name: "listEditor.edit:b" })).not.toBeInTheDocument();
  });

  it("就地编辑失焦即确认；删空即删除；改成已有值提示重复", () => {
    render(<Harness initial={["a", "b"]} />);
    fireEvent.click(screen.getByRole("button", { name: "listEditor.edit:a" }));
    const editor = screen.getByRole("textbox", { name: "listEditor.edit:a" });
    fireEvent.change(editor, { target: { value: "b" } });
    fireEvent.blur(editor);
    expect(current()).toEqual(["a", "b"]);
    expect(screen.getByText("listEditor.duplicate:b")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "listEditor.edit:a" }));
    const again = screen.getByRole("textbox", { name: "listEditor.edit:a" });
    fireEvent.change(again, { target: { value: "  " } });
    fireEvent.keyDown(again, { key: "Enter" });
    expect(current()).toEqual(["b"]);
  });

  it("删除按钮带条目名", () => {
    render(<Harness initial={["a", "b"]} />);
    fireEvent.click(screen.getByRole("button", { name: "listEditor.remove:a" }));
    expect(current()).toEqual(["b"]);
  });

  it("校验不过的条目留在列表里，标红并显示原因", () => {
    render(
      <Harness
        initial={["ok", "toolong"]}
        validate={(item) => (item.length > 3 ? "太长" : null)}
      />,
    );
    const items = screen.getAllByTestId("list-editor-item");
    expect(items[0]).not.toHaveAttribute("data-invalid");
    expect(items[1]).toHaveAttribute("data-invalid", "true");
    expect(screen.getByRole("alert").textContent).toBe("太长");
  });

  it("输入框失焦时把没按 Enter 的内容也加进去", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "pending" } });
    fireEvent.blur(input());
    expect(current()).toEqual(["pending"]);
  });

  it("空列表显示说明", () => {
    render(<Harness emptyText="还没有规则" />);
    expect(screen.getByText("还没有规则")).toBeInTheDocument();
  });
});

describe("ListEditor（chips）", () => {
  it("输入逗号（中英文）即拆成标签，剩下的留在输入框", () => {
    render(<Harness variant="chips" />);
    fireEvent.change(input(), { target: { value: "arch，rust,we" } });
    expect(current()).toEqual(["arch", "rust"]);
    expect(input()).toHaveValue("we");
  });

  it("Enter 添加；空框按退格删最后一个标签", () => {
    render(<Harness variant="chips" initial={["a"]} />);
    typeAndEnter("b");
    expect(current()).toEqual(["a", "b"]);
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(current()).toEqual(["a"]);
  });

  it("失焦提交，标签的删除按钮可用", () => {
    render(<Harness variant="chips" initial={["a"]} />);
    fireEvent.change(input(), { target: { value: "tail" } });
    fireEvent.blur(input());
    expect(current()).toEqual(["a", "tail"]);
    fireEvent.click(screen.getByRole("button", { name: "listEditor.remove:a" }));
    expect(current()).toEqual(["tail"]);
  });

  it("校验不过的标签标红，第一条原因显示在下方", () => {
    render(
      <Harness
        variant="chips"
        initial={["ok", "bad tag"]}
        validate={(item) => (item.includes(" ") ? "不能有空格" : null)}
      />,
    );
    expect(screen.getByText("bad tag")).toHaveAttribute("data-invalid", "true");
    expect(screen.getByText("不能有空格")).toBeInTheDocument();
  });
});
