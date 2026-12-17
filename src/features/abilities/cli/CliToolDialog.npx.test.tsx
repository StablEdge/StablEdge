import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { cliTool, npxTool } from "./__fixtures__/cliFixtures";
import { route } from "./__fixtures__/cliTestHarness";
import { CliToolDialog } from "./CliToolDialog";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const SPEC = "@modelcontextprotocol/inspector@0.14.0";

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
}

const pickNpx = () => fireEvent.click(screen.getByRole("radio", { name: "npx 包" }));
const scriptsSwitch = () => screen.getByRole("switch", { name: "运行安装脚本" });

describe("CliToolDialog › npx 来源", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
  });

  it("来源切换：默认本机路径；切到 npx 隐藏路径、出现包输入与开关，切回又出现路径", () => {
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "本机路径" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText(/^路径/)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();

    pickNpx();
    expect(screen.getByRole("radio", { name: "npx 包" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByLabelText(/^路径/)).toBeNull();
    expect(screen.getByLabelText(/^npx 包/)).toBeTruthy();
    expect(scriptsSwitch()).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "本机路径" }));
    expect(screen.getByLabelText(/^路径/)).toBeTruthy();
    expect(screen.queryByLabelText(/^npx 包/)).toBeNull();
  });

  it("开关默认关、无风险提示；打开后出现风险提示，关掉又消失", () => {
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    pickNpx();
    expect(scriptsSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByTestId("cli-npx-risk")).toBeNull();
    fireEvent.click(scriptsSwitch());
    expect(scriptsSwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("cli-npx-risk").textContent).toMatch(/安装脚本.*任意代码/);
    fireEvent.click(scriptsSwitch());
    expect(screen.queryByTestId("cli-npx-risk")).toBeNull();
  });

  it("成功：npx 添加不带路径（先填过路径也不带），默认 npxIgnoreScripts=true", async () => {
    route(invoke, { [CMD.CLI_ADD]: () => [npxTool({ name: "inspector" })] });
    const onSaved = vi.fn();
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={onSaved} />);
    fill("名称", "inspector");
    fill("路径", "C:\\tools\\inspector.exe");
    pickNpx();
    fill("npx 包", SPEC);
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_ADD, {
        input: {
          name: "inspector",
          path: null,
          npxSpec: SPEC,
          npxIgnoreScripts: true,
          summary: "",
          secretEnvNames: [],
        },
        scopeToken: "scope-1",
      }),
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it("成功：打开「运行安装脚本」后提交 npxIgnoreScripts=false", async () => {
    route(invoke, { [CMD.CLI_ADD]: () => [] });
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    fill("名称", "inspector");
    pickNpx();
    fill("npx 包", SPEC);
    fireEvent.click(scriptsSwitch());
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      input: { npxSpec: SPEC, npxIgnoreScripts: false, path: null },
    });
  });

  it("失败：npx 包写法不合规（latest / 范围 / 远程地址）时不提交并提示", async () => {
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    fill("名称", "inspector");
    pickNpx();
    for (const bad of ["cowsay@latest", "cowsay@^1.2.3", "git+https://x/y.git"]) {
      fill("npx 包", bad);
      fireEvent.click(screen.getByRole("button", { name: "添加" }));
      expect(await screen.findByText(/写法不合规/)).toBeTruthy();
    }
    expect(invoke).not.toHaveBeenCalled();
    fill("npx 包", SPEC);
    await waitFor(() => expect(screen.queryByText(/写法不合规/)).toBeNull());
  });

  it("新增时来源切换可用，不显示锁定提示", () => {
    render(<CliToolDialog tool={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "npx 包" })).not.toBeDisabled();
    expect(screen.queryByText("要换来源请删除后重新添加。")).toBeNull();
  });

  it("编辑 npx 条目：来源切换置灰、点了也不变，提示可见；保存只提交 npx 字段，path 为 null", async () => {
    route(invoke, { [CMD.CLI_UPDATE]: () => [npxTool()] });
    render(
      <CliToolDialog
        tool={npxTool({ npxIgnoreScripts: false })}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const pathRadio = screen.getByRole("radio", { name: "本机路径" });
    expect(pathRadio).toBeDisabled();
    expect(screen.getByRole("radio", { name: "npx 包" })).toBeDisabled();
    expect(screen.getByText("要换来源请删除后重新添加。")).toBeTruthy();
    fireEvent.click(pathRadio);
    expect(screen.getByRole("radio", { name: "npx 包" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByLabelText(/^路径/)).toBeNull();
    expect(screen.getByLabelText(/^npx 包/)).toHaveValue(SPEC);
    expect(scriptsSwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("cli-npx-risk")).toBeTruthy();

    fireEvent.click(scriptsSwitch());
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_UPDATE, {
        name: "mcp-inspector",
        input: {
          path: null,
          npxSpec: SPEC,
          npxIgnoreScripts: true,
          summary: "MCP 调试工具",
          secretEnvNames: [],
        },
        scopeToken: "scope-1",
      }),
    );
  });

  it("编辑本机路径条目：来源切换置灰，提示可见；保存不带 npx 字段", async () => {
    route(invoke, { [CMD.CLI_UPDATE]: () => [cliTool()] });
    render(<CliToolDialog tool={cliTool()} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "npx 包" })).toBeDisabled();
    expect(screen.getByText("要换来源请删除后重新添加。")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "npx 包" }));
    expect(screen.queryByLabelText(/^npx 包/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      input: {
        path: "C:\\Program Files\\GitHub CLI\\gh.exe",
        npxSpec: null,
        npxIgnoreScripts: null,
      },
    });
  });
});
