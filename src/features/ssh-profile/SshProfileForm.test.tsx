import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { SshProfileForm } from "./SshProfileForm";

const { pickFilePath } = vi.hoisted(() => ({ pickFilePath: vi.fn() }));

vi.mock("../../platform/dialog", () => ({ pickFilePath }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "ssh.form.namePlaceholder": "名称（如：开发服务器）",
        "ssh.form.hostPlaceholder": "主机地址",
        "ssh.form.portPlaceholder": "端口",
        "ssh.form.usernamePlaceholder": "用户名",
        "ssh.form.authPassword": "密码认证",
        "ssh.form.authKey": "私钥认证",
        "ssh.form.keyPathPlaceholder": "私钥文件路径（如：~/.ssh/id_ed25519）",
        "ssh.form.keyPathBrowse": "选择文件…",
        "ssh.form.keyPathDialogTitle": "选择 SSH 私钥文件",
        "ssh.form.passwordPlaceholder": "密码",
        "ssh.form.passphrasePlaceholder": "私钥口令（无口令可留空）",
        "ssh.form.secretHint": "凭据只写入系统凭据管理器，保存后不会回显。",
        "ssh.form.cancel": "取消",
        "ssh.form.save": "保存",
      })[key] ?? key,
  }),
}));

describe("SshProfileForm", () => {
  it("校验必要字段并提交规范化的密码认证请求", () => {
    const onSubmit = vi.fn();
    render(<SshProfileForm initial={null} saving={false} onSubmit={onSubmit} onCancel={vi.fn()} />);

    const save = screen.getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText("名称（如：开发服务器）"), {
      target: { value: " Dev Server " },
    });
    fireEvent.change(screen.getByPlaceholderText("主机地址"), {
      target: { value: " example.com " },
    });
    fireEvent.change(screen.getByPlaceholderText("用户名"), {
      target: { value: " deploy " },
    });
    fireEvent.change(screen.getByPlaceholderText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(save);

    expect(onSubmit).toHaveBeenCalledWith({
      id: null,
      name: "Dev Server",
      host: "example.com",
      port: 22,
      username: "deploy",
      auth_method: "password",
      private_key_path: null,
      secret: "secret",
    });
  });

  it("私钥认证必须填写私钥路径", () => {
    render(<SshProfileForm initial={null} saving={false} onSubmit={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText("名称（如：开发服务器）"), {
      target: { value: "Dev" },
    });
    fireEvent.change(screen.getByPlaceholderText("主机地址"), {
      target: { value: "example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("用户名"), {
      target: { value: "deploy" },
    });
    fireEvent.click(screen.getByRole("button", { name: "私钥认证" }));

    const save = screen.getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("私钥文件路径（如：~/.ssh/id_ed25519）"), {
      target: { value: "~/.ssh/id_ed25519" },
    });
    expect(save).toBeEnabled();
  });

  it("私钥认证可从系统文件对话框快速选择私钥文件", async () => {
    const keyPath = "C:\\Users\\dev\\.ssh\\id_ed25519";
    pickFilePath.mockResolvedValueOnce(keyPath);
    render(<SshProfileForm initial={null} saving={false} onSubmit={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "私钥认证" }));
    fireEvent.click(screen.getByRole("button", { name: "选择文件…" }));

    const field = screen.getByPlaceholderText("私钥文件路径（如：~/.ssh/id_ed25519）");
    await waitFor(() => expect(field).toHaveValue(keyPath));
    // 空路径时没有可信的初始目录，不把 `~` 占位示例传给系统对话框。
    expect(pickFilePath).toHaveBeenLastCalledWith({
      title: "选择 SSH 私钥文件",
      defaultPath: undefined,
    });

    pickFilePath.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "选择文件…" }));

    // 取消选择保持原值，并以当前绝对路径作为下次对话框的初始位置。
    expect(pickFilePath).toHaveBeenLastCalledWith({
      title: "选择 SSH 私钥文件",
      defaultPath: keyPath,
    });
    expect(field).toHaveValue(keyPath);
  });
});
