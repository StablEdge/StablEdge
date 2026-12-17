import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretEnvEntry } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { EVENT } from "../../../../platform/events";
import { FORGE_ACCOUNTS_SETTINGS_TAB } from "../access/forgeAccountNav";
import { SecretEnvSection } from "./SecretEnvSection";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const emitUiEventMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../../../../platform/emit", () => ({ emitUiEvent: emitUiEventMock }));

vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const ENTRY: SecretEnvEntry = {
  name: "OPENAI_API_KEY",
  description: "模型调用",
  group: null,
  createdAtMs: 1,
  updatedAtMs: 1,
  available: true,
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.SECRET_ENV_LIST)
      return [ENTRY, { ...ENTRY, name: "GONE_KEY", available: false }];
    if (cmd === CMD.SECRET_ENV_SET) return [ENTRY];
    if (cmd === CMD.SECRET_ENV_REVEAL) return "sk-old";
    return 1;
  });
});

describe("SecretEnvSection", () => {
  it("lists names without values and flags entries whose value is gone", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    expect(await screen.findByText("OPENAI_API_KEY")).toBeInTheDocument();
    expect(screen.getByText("值丢失")).toBeInTheDocument();
    expect(screen.getAllByTestId("secret-env-row")).toHaveLength(2);
  });

  it("reveals the current value on demand and hides it again", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    expect(screen.queryByTestId("secret-env-revealed")).not.toBeInTheDocument();
    const revealButtons = screen.getAllByRole("button", { name: "查看值" });
    expect(revealButtons[1]).toBeDisabled();

    await userEvent.click(revealButtons[0]);
    expect(await screen.findByTestId("secret-env-revealed")).toHaveTextContent("sk-old");
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_REVEAL,
      expect.objectContaining({ name: "OPENAI_API_KEY" }),
    );

    await userEvent.click(screen.getByRole("button", { name: "隐藏值" }));
    expect(screen.queryByTestId("secret-env-revealed")).not.toBeInTheDocument();
  });

  it("changes a value", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await userEvent.click(screen.getAllByRole("button", { name: "改值" })[0]);
    const input = screen.getByLabelText("新的值");
    expect(input).toHaveValue("");
    await userEvent.type(input, "sk-new");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({ items: [{ name: "OPENAI_API_KEY", value: "sk-new" }] }),
    );
  });

  it("X3：点删除先弹确认，取消不删", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await userEvent.click(screen.getAllByRole("button", { name: "删除" })[0]);
    expect(screen.getByText("删除这个密钥环境变量？")).toBeInTheDocument();
    const cancels = within(screen.getByRole("dialog")).getAllByRole("button", { name: "取消" });
    await userEvent.click(cancels[cancels.length - 1]);
    expect(screen.queryByText("删除这个密钥环境变量？")).not.toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_DELETE, expect.anything());
    expect(screen.getAllByTestId("secret-env-row")).toHaveLength(2);
  });

  it("X3：确认弹窗里点删除才删", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await userEvent.click(screen.getAllByRole("button", { name: "删除" })[0]);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_DELETE, expect.anything());
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_DELETE,
        expect.objectContaining({ names: ["OPENAI_API_KEY"] }),
      ),
    );
    await waitFor(() => expect(screen.getAllByTestId("secret-env-row")).toHaveLength(1));
  });

  it("D10：代码托管令牌只显示状态，编辑 / 断开改成「去代码托管账号」跳转", async () => {
    const forge: SecretEnvEntry = {
      ...ENTRY,
      name: "GH_TOKEN",
      description: "me@github.com",
      source: "forge",
    };
    const gitlab: SecretEnvEntry = {
      ...ENTRY,
      name: "GITLAB_TOKEN",
      description: "",
      updatedAtMs: 0,
      available: false,
      source: "forge",
    };
    invokeCmdMock.mockImplementation(async (cmd: string) =>
      cmd === CMD.SECRET_ENV_LIST ? [forge, gitlab] : 1,
    );
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("GH_TOKEN");
    expect(screen.getAllByText("代码托管账号")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "查看值" })).not.toBeInTheDocument();
    expect(screen.queryByText("值丢失")).not.toBeInTheDocument();
    expect(screen.getByText(/未连接代码托管账号/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "改值" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
    const links = screen.getAllByRole("button", { name: /去代码托管账号/ });
    expect(links).toHaveLength(2);

    await userEvent.click(links[0]);
    expect(emitUiEventMock).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: FORGE_ACCOUNTS_SETTINGS_TAB,
    });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_DELETE, expect.anything());
  });

  it("adds a secret with an upper-cased name", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await userEvent.type(screen.getByLabelText("变量名"), "github_token");
    await userEvent.type(screen.getByLabelText("用途"), "推送");
    await userEvent.type(screen.getByLabelText("值"), "ghp_x");
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({
        items: [{ name: "GITHUB_TOKEN", value: "ghp_x" }],
        description: "推送",
      }),
    );
    // L8：不在代码托管令牌名单里的变量直接添加，不问。
    expect(screen.queryByTestId("secret-env-forge-confirm")).not.toBeInTheDocument();
  });

  async function typeDraft(name: string, value: string) {
    await userEvent.type(screen.getByLabelText("变量名"), name);
    await userEvent.type(screen.getByLabelText("值"), value);
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
  }

  it("L8：添加 GH_TOKEN 先就地问要不要连成 GitHub 账号，点「连成账号」才提交", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await typeDraft("gh_token", "ghp_x");
    const confirm = screen.getByTestId("secret-env-forge-confirm");
    expect(within(confirm).getByText("把它连成 GitHub 账号？")).toBeInTheDocument();
    expect(
      within(confirm).getByText(/GH_TOKEN 会作为 GitHub 代码托管账号保存/),
    ).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: /去代码托管账号/ })).toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_SET, expect.anything());

    await userEvent.click(within(confirm).getByRole("button", { name: "连成账号" }));
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_SET,
        expect.objectContaining({ items: [{ name: "GH_TOKEN", value: "ghp_x" }] }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("secret-env-forge-confirm")).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("变量名")).toHaveValue("");
  });

  it("L8：确认里点「取消」不提交、不建账号，填好的内容留着", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await typeDraft("GH_TOKEN", "ghp_x");
    const confirm = screen.getByTestId("secret-env-forge-confirm");
    await userEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("secret-env-forge-confirm")).not.toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_SET, expect.anything());
    expect(screen.getByLabelText("变量名")).toHaveValue("GH_TOKEN");
  });

  it("L8：平台名按变量名来，GITLAB_TOKEN 问的是 GitLab 账号", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await typeDraft("GITLAB_TOKEN", "glpat_x");
    const confirm = screen.getByTestId("secret-env-forge-confirm");
    expect(within(confirm).getByText("把它连成 GitLab 账号？")).toBeInTheDocument();
    expect(
      within(confirm).getByText(/GITLAB_TOKEN 会作为 GitLab 代码托管账号保存/),
    ).toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_SET, expect.anything());
  });

  it("L8：改变量名就收起确认", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    await typeDraft("GH_TOKEN", "ghp_x");
    expect(screen.getByTestId("secret-env-forge-confirm")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("变量名"), "X");
    expect(screen.queryByTestId("secret-env-forge-confirm")).not.toBeInTheDocument();
  });

  it("新增时的值默认隐藏，可以点开看一眼再添加", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    await screen.findByText("OPENAI_API_KEY");
    const value = screen.getByLabelText("值") as HTMLInputElement;
    await userEvent.type(value, "ghp_x");
    expect(value.type).toBe("password");
    await userEvent.click(screen.getByRole("button", { name: "显示内容" }));
    expect(value.type).toBe("text");
    expect(value.value).toBe("ghp_x");
  });
});
