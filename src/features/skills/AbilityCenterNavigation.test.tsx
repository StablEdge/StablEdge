import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../i18n";
import { AbilityCenterNavigation } from "./AbilityCenterNavigation";

// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `abilityDomains.test`）。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

const noop = vi.fn();

const baseProps = {
  skillTab: "all" as const,
  syncing: false,
  onSectionChange: noop,
  onDomainChange: noop,
  onSkillTabChange: noop,
  onSync: noop,
  onToggleInstall: noop,
};

beforeEach(async () => {
  await initI18n("zh-CN");
  noop.mockClear();
});

describe("AbilityCenterNavigation", () => {
  it("顶部依次给出已装载 / 能力中心 / 企业的一级分段", () => {
    render(<AbilityCenterNavigation {...baseProps} section="loaded" domain="all" />);

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent?.trim())).toEqual([
      "已装载",
      "能力中心",
      "企业",
    ]);
    expect(screen.getByRole("tab", { name: "已装载" })).toHaveAttribute("aria-selected", "true");
    screen.getByRole("tab", { name: "能力中心" }).click();
    expect(noop).toHaveBeenCalledWith("center");
    screen.getByRole("tab", { name: "企业" }).click();
    expect(noop).toHaveBeenCalledWith("enterprise");
  });

  it("企业分段隐藏尚未支持企业 scope 的二级域和本地安装入口", () => {
    render(<AbilityCenterNavigation {...baseProps} section="enterprise" domain="skills" />);

    expect(screen.queryByRole("button", { name: "Skills" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /安装/ })).not.toBeInTheDocument();
  });

  it("保留 Skills、MCP 和插件入口，并在 MCP 与插件之间呈现 CLI 入口", () => {
    render(<AbilityCenterNavigation {...baseProps} section="center" domain="all" />);

    expect(screen.getByRole("button", { name: "Skills" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "MCP" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "插件" })).toBeInTheDocument();
    const cli = screen.getByRole("button", { name: "CLI" });
    expect(cli).toBeInTheDocument();
    const domains = screen
      .getAllByRole("button")
      .map((button) => button.textContent?.trim())
      .filter((label) => label === "MCP" || label === "CLI" || label === "插件");
    expect(domains).toEqual(["MCP", "CLI", "插件"]);
    cli.click();
    expect(noop).toHaveBeenCalledWith("cli");
  });

  it("在插件域把安装插件放在与安装技能相同的顶部操作区", () => {
    render(
      <AbilityCenterNavigation
        {...baseProps}
        section="center"
        domain="plugins"
        installLabel="安装插件"
      />,
    );

    screen.getByRole("button", { name: "安装插件" }).click();
    expect(noop).toHaveBeenCalledOnce();
  });

  it("已装载分段同样能触发安装，能力域按钮回写当前分段的过滤", () => {
    render(
      <AbilityCenterNavigation
        {...baseProps}
        section="loaded"
        domain="plugins"
        installLabel="安装插件"
      />,
    );

    expect(screen.getByRole("button", { name: "安装插件" })).toBeInTheDocument();
    screen.getByRole("button", { name: "Skills" }).click();
    expect(noop).toHaveBeenCalledWith("skills");
  });

  it("「全部」域也有安装入口——它是已装载的首屏，此前这里一个安装按钮都没有", () => {
    render(
      <AbilityCenterNavigation
        {...baseProps}
        section="loaded"
        domain="all"
        installLabel="安装能力"
      />,
    );

    screen.getByRole("button", { name: "安装能力" }).click();
    expect(noop).toHaveBeenCalledOnce();
  });

  it("页标题统一用导航名；技能来源只在能力中心的技能域作为第二组筛选出现", () => {
    const { rerender } = render(
      <AbilityCenterNavigation {...baseProps} section="center" domain="skills" />,
    );
    expect(screen.getByRole("heading", { name: "能力" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skills" })).toHaveAttribute("aria-pressed", "true");
    screen.getByRole("button", { name: "第三方库" }).click();
    expect(noop).toHaveBeenCalledWith("thirdparty");

    rerender(<AbilityCenterNavigation {...baseProps} section="loaded" domain="skills" />);
    expect(screen.queryByRole("button", { name: "第三方库" })).not.toBeInTheDocument();
  });

  it("同步是带提示的图标按钮，同步中禁用", () => {
    render(<AbilityCenterNavigation {...baseProps} section="loaded" domain="all" syncing />);
    expect(screen.getByRole("button", { name: "同步技能" })).toBeDisabled();
  });

  it("MCP 域不给安装按钮：还没有安装链路", () => {
    render(<AbilityCenterNavigation {...baseProps} section="loaded" domain="mcp" />);

    expect(screen.queryByRole("button", { name: /安装/ })).not.toBeInTheDocument();
  });

  it("CLI 域不给顶部安装按钮，也不给同步：CLI 页自带扫描与添加", () => {
    for (const section of ["loaded", "center"] as const) {
      const { unmount } = render(
        <AbilityCenterNavigation {...baseProps} section={section} domain="cli" />,
      );
      expect(screen.queryByRole("button", { name: /安装/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "同步技能" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "CLI" })).toHaveAttribute("aria-pressed", "true");
      unmount();
    }
  });

  it("判定文件期间禁用安装按钮，避免连点弹出两个文件框", () => {
    render(
      <AbilityCenterNavigation
        {...baseProps}
        section="loaded"
        domain="all"
        installLabel="安装能力"
        installBusy
      />,
    );

    expect(screen.getByRole("button", { name: "安装能力" })).toBeDisabled();
  });
});
