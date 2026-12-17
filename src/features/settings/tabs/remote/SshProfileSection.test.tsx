import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useSshProfileStore } from "../../../../stores/sshProfileStore";
import { SshProfileSection } from "./SshProfileSection";

const remove = vi.fn(async () => true);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  remove.mockClear();
  useSshProfileStore.setState({
    profiles: [
      {
        id: "p1",
        name: "build-box",
        host: "example.internal",
        port: 22,
        username: "dev",
        auth_method: "key",
        private_key_path: null,
        has_secret: false,
        created_at: "",
        updated_at: "",
      },
    ],
    loading: false,
    load: vi.fn(async () => undefined),
    remove,
  } as never);
});

describe("X3：删除 SSH 服务器", () => {
  it("点删除先弹红色确认，取消不删", async () => {
    const user = userEvent.setup();
    render(<SshProfileSection />);
    await user.click(screen.getByRole("button", { name: "删除" }));

    expect(screen.getByText("删除这台 SSH 服务器？")).toBeInTheDocument();
    expect(screen.getByText(/远程工作区和远程终端会断开/)).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: "删除" });
    expect(buttons.at(-1)).toHaveClass("bg-danger");

    await user.click(screen.getAllByRole("button", { name: "取消" }).at(-1)!);
    expect(remove).not.toHaveBeenCalled();
    expect(screen.queryByText("删除这台 SSH 服务器？")).not.toBeInTheDocument();
  });

  it("确认后才删", async () => {
    const user = userEvent.setup();
    render(<SshProfileSection />);
    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("button", { name: "删除" }).at(-1)!);
    await waitFor(() => expect(remove).toHaveBeenCalledWith("p1"));
  });
});
