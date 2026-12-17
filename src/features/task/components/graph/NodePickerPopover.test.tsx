import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../../../i18n";
import { getTaskNodeTypeDef } from "../../nodeRegistry";
import { NodePickerPopover } from "./NodePickerPopover";
import { buildNodePickerGroups } from "./nodePickerCandidates";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const triggerPort = getTaskNodeTypeDef("start")!.outputs[0];
const textPort = getTaskNodeTypeDef("text_input")!.outputs[0];

function renderPicker(port = triggerPort) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <NodePickerPopover
      anchor={{ x: 100, y: 100 }}
      direction="forward"
      groups={buildNodePickerGroups({ direction: "forward", port }, new Set(["start", "end"]))}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  return { onSelect, onClose, search: screen.getByPlaceholderText("搜索节点") };
}

function activeType(): string | null {
  return document.querySelector("[data-active]")?.getAttribute("data-picker-type") ?? null;
}

describe("NodePickerPopover", () => {
  it("focuses the search box and shows palette groups", () => {
    const { search } = renderPicker();
    expect(search).toHaveFocus();
    expect(screen.getByText("输入 / 输出")).toBeInTheDocument();
    expect(screen.getByText("执行")).toBeInTheDocument();
  });

  it("greys out incompatible nodes with the types they need", () => {
    renderPicker();
    const llm = document.querySelector('[data-picker-type="llm"]') as HTMLButtonElement;
    expect(llm).toBeDisabled();
    expect(llm).toHaveTextContent("要 文本 / 对象 / 图片");
    const textInput = document.querySelector('[data-picker-type="text_input"]');
    expect(textInput).toHaveTextContent("接 触发");
  });

  it("names the port it will connect to", () => {
    renderPicker(textPort);
    expect(document.querySelector('[data-picker-type="llm"]')).toHaveTextContent("接 上下文");
  });

  it("moves with arrows skipping disabled rows, selects with Enter", () => {
    const { search, onSelect } = renderPicker();
    // trigger 出发：text_input 可接，script / agent 可接（触发口），llm 置灰。
    expect(activeType()).toBe("text_input");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(activeType()).toBe("script");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(activeType()).toBe("agent");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    // 下一个 llm 置灰，被跳过，落到 code。
    expect(activeType()).toBe("code");
    fireEvent.keyDown(search, { key: "ArrowUp" });
    expect(activeType()).toBe("agent");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("agent");
  });

  it("does not select disabled rows on click", () => {
    const { onSelect } = renderPicker();
    fireEvent.click(document.querySelector('[data-picker-type="llm"]')!);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-picker-type="script"]')!);
    expect(onSelect).toHaveBeenCalledWith("script");
  });

  it("filters by node name and shows an empty state", () => {
    const { search } = renderPicker(textPort);
    fireEvent.change(search, { target: { value: "迭代" } });
    expect(document.querySelectorAll("[data-picker-type]")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "不存在的节点" } });
    expect(screen.getByText("没有匹配的节点")).toBeInTheDocument();
  });

  it("closes on Escape without selecting", () => {
    const { search, onClose, onSelect } = renderPicker();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
