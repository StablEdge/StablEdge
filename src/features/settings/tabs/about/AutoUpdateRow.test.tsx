/**
 * 设置 → 关于 → 自动更新开关：默认开、切换后写入设备级存储、写不进去时界面不变、
 * 没配更新通道的构建不显示；macOS 不支持后台下载与退出时安装，也不显示。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { STORAGE_KEY } from "../../../../platform/storage";
import { AutoUpdateRow } from "./AutoUpdateRow";

const updater = vi.hoisted(() => ({ enabled: true }));
const platform = vi.hoisted(() => ({ mac: false }));

vi.mock("../../../../platform/os", () => ({ isMacOS: () => platform.mac }));

vi.mock("../../../../platform/updater", () => ({
  isUpdaterEnabled: () => updater.enabled,
}));

const TOGGLE_NAME = "自动更新";
const KEY = STORAGE_KEY.SE_AUTO_UPDATE_V1;

function toggle() {
  return screen.getByRole("switch", { name: TOGGLE_NAME });
}

describe("AutoUpdateRow", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    updater.enabled = true;
    platform.mac = false;
    localStorage.removeItem(KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("没设置过时显示为开启", () => {
    render(<AutoUpdateRow />);

    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("关掉后写入存储，再次打开页面仍是关闭", () => {
    const first = render(<AutoUpdateRow />);
    fireEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(localStorage.getItem(KEY)).toBe("0");

    first.unmount();
    render(<AutoUpdateRow />);
    expect(toggle()).toHaveAttribute("aria-checked", "false");
  });

  it("重新打开后写回开启", () => {
    localStorage.setItem(KEY, "0");
    render(<AutoUpdateRow />);

    fireEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem(KEY)).toBe("1");
  });

  it("存储写不进去时开关保持原位", () => {
    render(<AutoUpdateRow />);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    fireEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("没配更新通道的构建不显示开关", () => {
    updater.enabled = false;
    render(<AutoUpdateRow />);

    expect(screen.queryByRole("switch", { name: TOGGLE_NAME })).toBeNull();
  });

  it("macOS 不显示开关（宿主不支持后台下载与退出时静默安装）", () => {
    platform.mac = true;
    render(<AutoUpdateRow />);

    expect(screen.queryByRole("switch", { name: TOGGLE_NAME })).toBeNull();
  });
});
