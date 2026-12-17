import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string) =>
    cmd === "subagent_sandbox_clear"
      ? { removed: 3 }
      : { bytes: 2048, slots: 4, busy: 1, held: 0, repos: 2, poolSize: 4 },
  ),
);
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("./SandboxGcPolicyRows", () => ({ SandboxGcPolicyRows: () => null }));
vi.mock("./ShadowExcludesRow", () => ({ ShadowExcludesRow: () => null }));

import { SubagentSandboxSection } from "./SubagentSandboxSection";

const clearCalls = () => invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.SUBAGENT_SANDBOX_CLEAR);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockClear();
});

// 12-01：全文统一叫「子代理工作区」，不再混用「沙箱」。
describe("X3：清空子代理工作区缓存", () => {
  it("点清空缓存先确认，取消不清空", async () => {
    const user = userEvent.setup();
    render(<SubagentSandboxSection onError={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "清空缓存" });
    await waitFor(() => expect(button).toBeEnabled());

    await user.click(button);
    expect(screen.getByText("清空子代理工作区缓存？")).toBeInTheDocument();
    expect(screen.getByText(/当前工作区共占 2(\.0)? KB/)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "取消" }).at(-1)!);

    expect(clearCalls()).toHaveLength(0);
    expect(screen.queryByText("清空子代理工作区缓存？")).not.toBeInTheDocument();
  });

  it("确认后才清空并显示删除的槽位数", async () => {
    const user = userEvent.setup();
    render(<SubagentSandboxSection onError={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "清空缓存" });
    await waitFor(() => expect(button).toBeEnabled());

    await user.click(button);
    expect(clearCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "清空" }));

    await waitFor(() => expect(clearCalls()).toHaveLength(1));
    expect(await screen.findByText("已删除 3 个空闲槽位")).toBeInTheDocument();
    expect(screen.queryByText("清空子代理工作区缓存？")).not.toBeInTheDocument();
  });
});

describe("子代理工作区说明", () => {
  it("不挂与页名同名的小节标题，只有一句说明", async () => {
    render(<SubagentSandboxSection onError={vi.fn()} />);
    expect(await screen.findByText("子代理改代码时用的隔离副本，不动你的工作目录。")).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
