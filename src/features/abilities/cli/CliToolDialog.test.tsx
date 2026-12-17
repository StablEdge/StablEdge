import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { CommandError } from "../../../platform/invoke";
import { cliTool } from "./__fixtures__/cliFixtures";
import { route } from "./__fixtures__/cliTestHarness";
import { CliToolDialog } from "./CliToolDialog";
import { LOCAL_CLI_DETECT_FAILED } from "./constantsErrors";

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

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
}

function renderDialog(tool: Parameters<typeof cliTool>[0] | null = null) {
  const handlers = { onClose: vi.fn(), onSaved: vi.fn() };
  render(<CliToolDialog tool={tool ? cliTool(tool) : null} {...handlers} />);
  return handlers;
}

describe("CliToolDialog", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
  });

  it("说明只记变量名，密钥值去密钥页或 secret_env 填", () => {
    renderDialog();
    expect(screen.getByText(/密钥的值请到密钥页或通过 secret_env 填写/)).toBeTruthy();
  });

  it("成功：手动添加带作用域令牌，路径留空传 null，变量名拆成数组", async () => {
    route(invoke, { [CMD.CLI_ADD]: () => [cliTool({ name: "aws", source: "manual" })] });
    const { onSaved } = renderDialog();
    fill("名称", "aws");
    fill("用途说明", "AWS 命令行");
    fill("密钥环境变量名", "AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY");
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_ADD, {
        input: {
          name: "aws",
          path: null,
          npxSpec: null,
          npxIgnoreScripts: null,
          summary: "AWS 命令行",
          secretEnvNames: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
        },
        scopeToken: "scope-1",
      }),
    );
    expect(onSaved).toHaveBeenCalledWith([cliTool({ name: "aws", source: "manual" })]);
  });

  it("失败：名称与变量名不合规时不提交，并给出提示", async () => {
    renderDialog();
    fill("名称", "-bad name");
    fill("密钥环境变量名", "gh_token");
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(await screen.findByText(/名称不合规/)).toBeTruthy();
    expect(screen.getByText(/变量名不合规：gh_token/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    fill("名称", "gh");
    await waitFor(() => expect(screen.queryByText(/名称不合规/)).toBeNull());
  });

  it("边界：名称为空也算不合规", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(await screen.findByText(/名称不合规/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("失败：添加时宿主检测失败，按错误码显示文案且不关闭", async () => {
    route(invoke, {
      [CMD.CLI_ADD]: () => {
        throw new CommandError({ code: LOCAL_CLI_DETECT_FAILED, message: "raw", retryable: false });
      },
    });
    const { onSaved } = renderDialog();
    fill("名称", "gh");
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(await screen.findByText("检测失败：无法运行该程序或检测超时。")).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("编辑：名称不可改，提交 cli_update 带名字、补丁与作用域令牌", async () => {
    route(invoke, { [CMD.CLI_UPDATE]: () => [cliTool({ summary: "新说明" })] });
    renderDialog({});
    expect(screen.getByText("编辑 CLI「gh」")).toBeTruthy();
    expect(screen.getByLabelText(/^名称/)).toBeDisabled();
    fill("用途说明", "新说明");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_UPDATE, {
        name: "gh",
        input: {
          path: "C:\\Program Files\\GitHub CLI\\gh.exe",
          npxSpec: null,
          npxIgnoreScripts: null,
          summary: "新说明",
          secretEnvNames: ["GH_TOKEN"],
        },
        scopeToken: "scope-1",
      }),
    );
  });
});
