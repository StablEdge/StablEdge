import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { detail } from "./__fixtures__/mcpFixtures";
import { McpServerDetailDialog } from "./McpServerDetailDialog";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));

function renderDialog(initialTab?: "logs") {
  invoke.mockImplementation((cmd: string) =>
    Promise.resolve(
      cmd === CMD.MCP_GET_SERVER
        ? detail()
        : cmd === CMD.MCP_GET_LOGS
          ? { stderr: [], events: [], recentCalls: [] }
          : undefined,
    ),
  );
  render(
    <McpServerDetailDialog
      serverId="srv-fs"
      catalogTick={0}
      onClose={vi.fn()}
      onChanged={vi.fn()}
      onRequestTrust={vi.fn()}
      {...(initialTab ? { initialTab } : {})}
    />,
  );
}

const logsCalled = () => invoke.mock.calls.some(([cmd]) => cmd === CMD.MCP_GET_LOGS);

describe("McpServerDetailDialog initialTab", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
  });

  it("不传 initialTab 时和原来一样默认打开概览", async () => {
    renderDialog();
    expect(await screen.findByRole("radio", { name: "概览" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "日志" })).toHaveAttribute("aria-checked", "false");
    expect(await screen.findByText("重新连接")).toBeTruthy();
    expect(logsCalled()).toBe(false);
  });

  it("传 logs 时直接打开日志标签", async () => {
    renderDialog("logs");
    expect(await screen.findByRole("radio", { name: "日志" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await waitFor(() => expect(logsCalled()).toBe(true));
    expect(screen.queryByText("重新连接")).toBeNull();
  });
});
