/**
 * 能力页「已装载」按宿主系统：图形版在所有系统上都开放插件（Linux 也一样，用户 11-23 15:5x 更正），都挂插件区。
 * 宿主平台在这里显式切换；各区块换成占位，只查挂不挂。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../abilities/mcp/McpLoadedSection", () => ({
  McpLoadedSection: () => <div>mcp-loaded-section</div>,
}));
vi.mock("../abilities/cli/CliLoadedSection", () => ({ CliLoadedSection: () => null }));

import { AbilityLoadedSection } from "./AbilityLoadedSection";

const SECTIONS = {
  skillsGrid: <div>skills-grid</div>,
  pluginSection: <div>plugin-section</div>,
  mcpSection: <div>mcp-section</div>,
};

beforeEach(() => {
  host.linux = false;
});

describe("AbilityLoadedSection · 按宿主系统", () => {
  it("非 Linux：「全部」和「插件」都挂插件区", () => {
    const all = render(
      <AbilityLoadedSection filter="all" loading={false} hasSkills {...SECTIONS} />,
    );
    expect(screen.getByText("plugin-section")).toBeInTheDocument();
    all.unmount();

    render(<AbilityLoadedSection filter="plugins" loading={false} hasSkills {...SECTIONS} />);
    expect(screen.getByText("plugin-section")).toBeInTheDocument();
  });

  it("Linux：「全部」同样挂插件区，技能和 MCP 照常", () => {
    host.linux = true;
    render(<AbilityLoadedSection filter="all" loading={false} hasSkills {...SECTIONS} />);

    expect(screen.getByText("plugin-section")).toBeInTheDocument();
    expect(screen.getByText("skills-grid")).toBeInTheDocument();
    expect(screen.getByText("mcp-loaded-section")).toBeInTheDocument();
  });

  it("Linux：「插件」域挂插件区", () => {
    host.linux = true;
    render(<AbilityLoadedSection filter="plugins" loading={false} hasSkills {...SECTIONS} />);

    expect(screen.getByText("plugin-section")).toBeInTheDocument();
  });
});
