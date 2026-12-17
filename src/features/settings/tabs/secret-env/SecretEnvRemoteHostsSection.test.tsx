import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteHostGrant } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { SecretEnvRemoteHostsSection } from "./SecretEnvRemoteHostsSection";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const HOST: RemoteHostGrant = {
  profileId: "p-1",
  target: "deploy@10.0.0.5:22",
  grantedAtMs: 1,
  updatedAtMs: 1,
  allowed: ["API_KEY", "DB_PASSWORD"],
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockImplementation(async (cmd: string, args?: { names?: string[] }) => {
    if (cmd === CMD.SECRET_ENV_REMOTE_HOSTS_LIST) return [HOST];
    if (cmd === CMD.SECRET_ENV_REMOTE_SET_ALLOWED) return { ...HOST, allowed: args?.names ?? [] };
    return true;
  });
});

describe("SecretEnvRemoteHostsSection", () => {
  it("lists granted hosts with their allowlists", async () => {
    render(<SecretEnvRemoteHostsSection onError={vi.fn()} />);
    expect(await screen.findByText("deploy@10.0.0.5:22")).toBeInTheDocument();
    expect(screen.getByText("API_KEY")).toBeInTheDocument();
    expect(screen.getByText("DB_PASSWORD")).toBeInTheDocument();
  });

  it("adds an upper-cased name to the allowlist", async () => {
    render(<SecretEnvRemoteHostsSection onError={vi.fn()} />);
    await screen.findByText("deploy@10.0.0.5:22");
    await userEvent.type(screen.getByLabelText("加入白名单的变量名"), "oss_key");
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_REMOTE_SET_ALLOWED,
      expect.objectContaining({ profileId: "p-1", names: ["API_KEY", "DB_PASSWORD", "OSS_KEY"] }),
    );
    expect(await screen.findByText("OSS_KEY")).toBeInTheDocument();
  });

  it("removes a name from the allowlist", async () => {
    render(<SecretEnvRemoteHostsSection onError={vi.fn()} />);
    await screen.findByText("deploy@10.0.0.5:22");
    await userEvent.click(screen.getByRole("button", { name: "从白名单移除 API_KEY" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_REMOTE_SET_ALLOWED,
      expect.objectContaining({ names: ["DB_PASSWORD"] }),
    );
    await waitFor(() => expect(screen.queryByText("API_KEY")).not.toBeInTheDocument());
  });

  it("X3：撤销先弹确认，取消不撤销", async () => {
    render(<SecretEnvRemoteHostsSection onError={vi.fn()} />);
    await screen.findByText("deploy@10.0.0.5:22");
    await userEvent.click(screen.getByRole("button", { name: "撤销授权" }));
    const cancels = within(screen.getByRole("dialog")).getAllByRole("button", { name: "取消" });
    await userEvent.click(cancels[cancels.length - 1]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_REMOTE_REVOKE, expect.anything());
    expect(screen.getByTestId("secret-env-remote-host")).toBeInTheDocument();
  });

  it("X3：确认弹窗里点撤销才撤销", async () => {
    render(<SecretEnvRemoteHostsSection onError={vi.fn()} />);
    await screen.findByText("deploy@10.0.0.5:22");
    await userEvent.click(screen.getByRole("button", { name: "撤销授权" }));
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_REMOTE_REVOKE, expect.anything());
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "撤销" }));
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_REMOTE_REVOKE,
        expect.objectContaining({ profileId: "p-1" }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("secret-env-remote-host")).not.toBeInTheDocument(),
    );
  });

  it("reports load errors", async () => {
    invokeCmdMock.mockRejectedValue(new Error("boom"));
    const onError = vi.fn();
    render(<SecretEnvRemoteHostsSection onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Error: boom"));
  });
});
