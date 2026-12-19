/**
 * 设置 › 通用 › 窗口与启动 ›「关闭主窗口时」按宿主系统换一句话：第二项在 Linux 上显示
 * 「收起窗口，继续运行」（那里不一定有托盘），其它系统照旧是「最小化到托盘」。
 * 两边存下来的值都是 `tray`。宿主平台在这里显式切换；同页的开机启动和 Ctrl+H 两行换成空的。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("./AutostartRow", () => ({ AutostartRow: () => null }));
vi.mock("../general/GeneralTab", () => ({ HideShortcutRow: () => null }));

import { PREF_KEY_CLOSE_BEHAVIOR } from "../../../../components/chrome/closeBehavior";
import { initI18n } from "../../../../i18n";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { SystemWindowPage } from "./SystemTab";

const TRAY = "最小化到托盘";
const TRAY_LINUX = "收起窗口，继续运行";
const EXIT = "直接退出";

/** 先把设置放在「直接退出」，再从下拉里点 `label` 这一项；返回下拉里列出的各项和点完以后存下来的值。 */
async function pickFromExit(
  label: string,
): Promise<{ offered: string[]; stored: string | undefined }> {
  useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "exit" } });
  const user = userEvent.setup();
  render(<SystemWindowPage />);

  await user.click(screen.getByRole("button", { name: new RegExp(EXIT) }));
  await screen.findByRole("listbox");
  const offered = screen.getAllByRole("option").map((option) => option.textContent ?? "");
  await user.click(screen.getByRole("option", { name: new RegExp(label) }));
  return { offered, stored: useUiPreferences.getState().values[PREF_KEY_CLOSE_BEHAVIOR] };
}

describe("设置 › 通用 › 窗口与启动 ›「关闭主窗口时」· 按宿主系统", () => {
  beforeEach(async () => {
    host.linux = false;
    await initI18n("zh-CN");
    useUiPreferences.setState({ values: {} });
  });

  it("非 Linux：默认选中的那一项显示「最小化到托盘」", () => {
    render(<SystemWindowPage />);

    expect(screen.getByRole("button", { name: new RegExp(TRAY) })).toBeInTheDocument();
    expect(screen.queryByText(TRAY_LINUX)).toBeNull();
  });

  it("Linux：默认选中的那一项显示「收起窗口，继续运行」", () => {
    host.linux = true;
    render(<SystemWindowPage />);

    expect(screen.getByRole("button", { name: new RegExp(TRAY_LINUX) })).toBeInTheDocument();
    expect(screen.queryByText(TRAY)).toBeNull();
  });

  it("非 Linux：下拉里是「最小化到托盘」，选它存的是 tray", async () => {
    const { offered, stored } = await pickFromExit(TRAY);

    expect(offered).toContain(TRAY);
    expect(offered).not.toContain(TRAY_LINUX);
    expect(stored).toBe("tray");
  });

  it("Linux：下拉里是「收起窗口，继续运行」，选它存的还是 tray", async () => {
    host.linux = true;
    const { offered, stored } = await pickFromExit(TRAY_LINUX);

    expect(offered).toContain(TRAY_LINUX);
    expect(offered).not.toContain(TRAY);
    expect(stored).toBe("tray");
  });
});
