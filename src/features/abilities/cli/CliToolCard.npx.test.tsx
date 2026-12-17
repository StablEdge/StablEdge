import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { cliTool, npxTool } from "./__fixtures__/cliFixtures";
import { CliToolCard } from "./CliToolCard";

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

function renderCard(tool = npxTool()) {
  const onToggle = vi.fn();
  render(
    <CliToolCard tool={tool} busy={false} onToggle={onToggle} onMenu={vi.fn()} onOpen={vi.fn()} />,
  );
  return onToggle;
}

function statusTone(label: string) {
  return screen.getByText(label).closest("[data-status-tone]")?.getAttribute("data-status-tone");
}

describe("CliToolCard › npx 条目与按需下载", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("on_demand 显示「按需下载」标签，用正常色", () => {
    renderCard();
    expect(statusTone("按需下载")).toBe("ok");
  });

  it("on_demand 且未启用的条目可以启用", () => {
    const onToggle = renderCard(npxTool({ enabled: false }));
    const toggle = screen.getByRole("switch");
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(screen.queryByText("未检测到已安装，无法启用")).toBeNull();
  });

  it("只读展示登记信息：npx 包与安装脚本关；管理页不展示 invocation", () => {
    renderCard();
    expect(screen.getByTestId("cli-card-npx-spec").textContent).toBe(
      "npx 包：@modelcontextprotocol/inspector@0.14.0",
    );
    expect(screen.getByTestId("cli-card-npx-scripts").textContent).toBe("不运行安装脚本");
    expect(screen.queryByTestId("cli-card-invocation")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("安装脚本打开的条目显示「运行安装脚本」", () => {
    renderCard(npxTool({ npxIgnoreScripts: false }));
    expect(screen.getByTestId("cli-card-npx-scripts").textContent).toBe("运行安装脚本");
  });

  it("npx 条目 not_found（本机没有 npx）且未启用时开关禁用，提示需要 Node", () => {
    renderCard(npxTool({ status: "not_found", enabled: false }));
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByText(/需要 Node/)).toBeTruthy();
    expect(screen.queryByText("未检测到已安装，无法启用")).toBeNull();
    expect(statusTone("未找到")).toBe("off");
  });

  it("普通条目 not_found 仍是原提示，不出现 npx 行与 Node 提示", () => {
    renderCard(cliTool({ status: "not_found", enabled: false }));
    expect(screen.getByText("未检测到已安装，无法启用")).toBeTruthy();
    expect(screen.queryByText(/需要 Node/)).toBeNull();
    expect(screen.queryByTestId("cli-card-npx-spec")).toBeNull();
    expect(screen.queryByTestId("cli-card-npx-scripts")).toBeNull();
  });
});
