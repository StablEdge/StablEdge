import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AbilityLoadedSection } from "../skills/AbilityLoadedSection";
import { LocalAbilitySection } from "./LocalAbilitySection";

vi.mock("./cli/CliSection", () => ({ CliSection: () => <div>cli-section</div> }));
vi.mock("./mcp/McpSection", () => ({ McpSection: () => <div>mcp-section</div> }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const LOADED_SLOTS = {
  loading: false,
  hasSkills: true,
  skillsGrid: <div>skills-grid</div>,
  pluginSection: <div>plugin-section</div>,
};

describe("LocalAbilitySection", () => {
  it("能力中心入口：标签为 cli 渲染 CliSection，为 mcp 仍渲染 McpSection", () => {
    const { rerender } = render(<LocalAbilitySection domain="cli" />);
    expect(screen.getByText("cli-section")).toBeInTheDocument();
    expect(screen.queryByText("mcp-section")).toBeNull();

    rerender(<LocalAbilitySection domain="mcp" />);
    expect(screen.getByText("mcp-section")).toBeInTheDocument();
    expect(screen.queryByText("cli-section")).toBeNull();
  });

  it("已装载入口：mcp 筛选经 AbilityLoadedSection 的 mcpSection 槽仍渲染 McpSection", () => {
    // 已装载页的 CLI 筛选要等合并人在 AbilityLoadedSection 里补 `filter === "cli"` 分支后才走这个槽。
    render(
      <AbilityLoadedSection
        filter="mcp"
        {...LOADED_SLOTS}
        mcpSection={<LocalAbilitySection domain="mcp" />}
      />,
    );
    expect(screen.getByText("mcp-section")).toBeInTheDocument();
    expect(screen.queryByText("cli-section")).toBeNull();
  });

  it("边界：其他能力域（全部 / 技能 / 插件）都落到 McpSection，不误出 CLI", () => {
    for (const domain of ["all", "skills", "plugins"] as const) {
      const { unmount } = render(<LocalAbilitySection domain={domain} />);
      expect(screen.getByText("mcp-section")).toBeInTheDocument();
      expect(screen.queryByText("cli-section")).toBeNull();
      unmount();
    }
  });
});
