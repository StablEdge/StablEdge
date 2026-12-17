import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatModel } from "../../stores/modelStore";
import { AUTO_MODEL_KEY } from "../../stores/modelCatalog";
import { ModelCascader } from "./ModelCascader";

const listed: ChatModel = { key: "vendor/live", label: "Live", displayName: "Live" };

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("ModelCascader 已下架的当前模型", () => {
  it("触发器标出已下架，第二列顶部列出且不可点", () => {
    const onSelectModel = vi.fn();
    render(
      <ModelCascader models={[listed]} selectedKey="vendor/gone" onSelectModel={onSelectModel} />,
    );

    const trigger = screen.getByTestId("model-cascader-trigger");
    expect(trigger).toHaveTextContent("vendor/gone（已下架）");
    fireEvent.click(trigger);

    const row = screen.getByTestId("model-cascader-delisted");
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveTextContent("已下架");
    fireEvent.click(row);
    expect(onSelectModel).not.toHaveBeenCalled();

    // 在架的模型照常可选。
    fireEvent.click(screen.getByText("Live"));
    expect(onSelectModel).toHaveBeenCalledWith("vendor/live");
  });

  it("目录为空时不判下架，也不列出下架行", () => {
    render(<ModelCascader models={[]} selectedKey="vendor/gone" onSelectModel={vi.fn()} />);

    const trigger = screen.getByTestId("model-cascader-trigger");
    expect(trigger).toHaveTextContent("选择模型");
    fireEvent.click(trigger);
    expect(screen.queryByTestId("model-cascader-delisted")).toBeNull();
  });

  it("未选择或选的是 auto 时显示占位而不是已下架", () => {
    const { rerender } = render(
      <ModelCascader models={[listed]} selectedKey="" onSelectModel={vi.fn()} />,
    );
    expect(screen.getByTestId("model-cascader-trigger")).toHaveTextContent("选择模型");

    rerender(
      <ModelCascader models={[listed]} selectedKey={AUTO_MODEL_KEY} onSelectModel={vi.fn()} />,
    );
    expect(screen.getByTestId("model-cascader-trigger")).toHaveTextContent("选择模型");
  });
});
