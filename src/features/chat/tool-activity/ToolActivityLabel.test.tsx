// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ToolActivityLabel } from "./ToolActivityLabel";
import { ACTIVITY_SHIMMER_CLASS } from "../../../shared/ui/ActivityShimmer";

const ICON = <svg data-testid="tool-icon" />;

describe("ToolActivityLabel", () => {
  it("进行中：图标与「正在调用」流光，后接工具正式名称而非 action_name", () => {
    render(
      <ToolActivityLabel
        icon={ICON}
        label="运行相关测试"
        toolName="terminal"
        input='{"action":"execute"}'
        running
        iconClassName=""
        labelClassName=""
      />,
    );

    const lead = screen.getByText("tool.invoking").parentElement!;
    expect(lead).toHaveClass(ACTIVITY_SHIMMER_CLASS);
    expect(lead).toContainElement(screen.getByTestId("tool-icon"));
    expect(screen.getByText("toolName.terminal.execute")).not.toHaveClass(ACTIVITY_SHIMMER_CLASS);
    expect(screen.queryByText("运行相关测试")).not.toBeInTheDocument();
  });

  it("进行中但查不到正式名称时退回原标题", () => {
    render(
      <ToolActivityLabel
        label="插件动作"
        toolName="plugin_unknown"
        running
        iconClassName=""
        labelClassName=""
      />,
    );

    expect(screen.getByText("插件动作")).toBeInTheDocument();
  });

  it("结束后回到图标 + 原标题，没有流光", () => {
    const { container } = render(
      <ToolActivityLabel
        icon={ICON}
        label="运行相关测试"
        toolName="terminal"
        running={false}
        iconClassName=""
        labelClassName=""
      />,
    );

    expect(screen.getByText("运行相关测试")).toBeInTheDocument();
    expect(screen.queryByText("tool.invoking")).not.toBeInTheDocument();
    expect(container.querySelector(`.${ACTIVITY_SHIMMER_CLASS}`)).toBeNull();
  });
});
