import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { summary } from "./__fixtures__/mcpFixtures";
import { McpServerRow } from "./McpServerRow";

function renderRow(overrides: Parameters<typeof summary>[0] = {}, busy = false) {
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  render(
    <ul>
      <McpServerRow server={summary(overrides)} busy={busy} onOpen={onOpen} onToggle={onToggle} />
    </ul>,
  );
  return { onOpen, onToggle };
}

describe("McpServerRow", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("保留 testid / server-id / aria-label，点行打开详情，开关切换且不打开详情", () => {
    const { onOpen, onToggle } = renderRow();
    const row = screen.getByTestId("mcp-server-row");
    expect(row.tagName).toBe("LI");
    expect(row).toHaveAttribute("data-server-id", "srv-fs");
    fireEvent.click(screen.getByRole("button", { name: "打开 fs 的详情" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    const toggle = screen.getByRole("switch", { name: "启用或停用 fs" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3 个工具")).toBeTruthy();
    expect(screen.getByText("本地文件")).toBeTruthy();
  });

  it("待信任时开关按关闭显示；有错误时显示错误并显示待确认工具数", () => {
    renderRow({
      status: "untrusted",
      newToolCount: 1,
      changedToolCount: 2,
      lastError: { code: "UNKNOWN_CODE", message: "boom" },
    });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.queryByText("本地文件")).toBeNull();
    expect(screen.getByText("3 个工具待确认")).toBeTruthy();
  });

  it("busy 时开关禁用", () => {
    renderRow({}, true);
    expect(screen.getByRole("switch")).toBeDisabled();
  });
});
