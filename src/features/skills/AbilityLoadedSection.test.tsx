import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AbilityLoadedSection } from "./AbilityLoadedSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// 「全部」里自带数据源的 MCP 区块走宿主命令与事件；本文件只测编排，真实区块见 `.mcp.test.tsx`。
vi.mock("../abilities/mcp/McpLoadedSection", () => ({
  McpLoadedSection: () => <div>mcp-loaded-section</div>,
}));
vi.mock("../abilities/cli/CliLoadedSection", () => ({ CliLoadedSection: () => null }));
// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `.host.test`）。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
// 能力合集区块自己读功力包清单；真实区块见 `PowerPackLoadedSection.test.tsx`。
vi.mock("../abilities/power-pack/PowerPackLoadedSection", () => ({
  PowerPackLoadedSection: () => <div>power-pack-loaded-section</div>,
}));

const SECTIONS = {
  skillsGrid: <div>skills-grid</div>,
  pluginSection: <div>plugin-section</div>,
  mcpSection: <div>mcp-section</div>,
};

describe("AbilityLoadedSection", () => {
  it("技能还在读时只占技能段的骨架，插件段照常自己出", () => {
    render(<AbilityLoadedSection filter="all" loading hasSkills={false} {...SECTIONS} />);

    expect(screen.getAllByTestId("card-skeleton").length).toBeGreaterThan(0);
    expect(screen.getByText("plugin-section")).toBeInTheDocument();
    expect(screen.queryByText("skills-grid")).toBeNull();
  });

  it("后台同步时已有的技能卡片照常显示，不退回骨架", () => {
    render(<AbilityLoadedSection filter="all" loading hasSkills {...SECTIONS} />);

    expect(screen.getByText("skills-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("card-skeleton")).toBeNull();
  });

  it("技能页读完且为空时给空状态", () => {
    render(
      <AbilityLoadedSection filter="skills" loading={false} hasSkills={false} {...SECTIONS} />,
    );

    expect(screen.getByText("ability.loaded.empty.title")).toBeInTheDocument();
    expect(screen.queryByTestId("card-skeleton")).toBeNull();
  });

  it("「全部」挂上 MCP 总览区块；没有技能时不出技能标题，MCP 与插件照常出", () => {
    render(<AbilityLoadedSection filter="all" loading={false} hasSkills={false} {...SECTIONS} />);

    expect(screen.getByText("mcp-loaded-section")).toBeInTheDocument();
    expect(screen.getByText("plugin-section")).toBeInTheDocument();
    expect(screen.queryByText("ability.tab.skills")).toBeNull();
    expect(screen.queryByText("mcp-section")).toBeNull();
  });

  it("「全部」视图包含能力合集段，排在 MCP 之后、插件之前；技能筛选下没有", () => {
    const { unmount } = render(
      <AbilityLoadedSection filter="all" loading={false} hasSkills {...SECTIONS} />,
    );
    const packs = screen.getByText("power-pack-loaded-section");
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(screen.getByText("mcp-loaded-section").compareDocumentPosition(packs) & follows).toBe(
      follows,
    );
    expect(packs.compareDocumentPosition(screen.getByText("plugin-section")) & follows).toBe(
      follows,
    );
    unmount();

    render(<AbilityLoadedSection filter="skills" loading={false} hasSkills {...SECTIONS} />);
    expect(screen.queryByText("power-pack-loaded-section")).toBeNull();
  });
});
