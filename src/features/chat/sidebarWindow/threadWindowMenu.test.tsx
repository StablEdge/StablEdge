import { render, screen } from "@testing-library/react";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadOtherWindowMark } from "./ThreadOtherWindowMark";
import { threadWindowEntry } from "./threadWindowMenu";

const owners = vi.hoisted(() => ({
  focusThreadOwnerWindow: vi.fn(() => Promise.resolve(true)),
  openThreadInNewWindow: vi.fn(() => Promise.resolve(true)),
  useThreadOwnerWindow: vi.fn(() => null),
}));

vi.mock("../../multi-window/threadOwners", () => owners);

const t = ((key: string) => key) as unknown as TFunction<"workspace">;

beforeEach(() => {
  owners.focusThreadOwnerWindow.mockClear();
  owners.openThreadInNewWindow.mockClear();
});

describe("对话与窗口菜单（接口-B §4）", () => {
  it("没在别的窗口打开：「在新窗口中打开」", () => {
    const entry = threadWindowEntry("t1", null, t);
    expect(entry.key).toBe("openInNewWindow");
    expect(entry.label).toBe("thread.openInNewWindow");
    entry.onSelect();
    expect(owners.openThreadInNewWindow).toHaveBeenCalledWith("t1");
    expect(owners.focusThreadOwnerWindow).not.toHaveBeenCalled();
  });

  it("在别的窗口开着：「切换到所在窗口」", () => {
    const entry = threadWindowEntry("t1", "main-2", t);
    expect(entry.key).toBe("focusOwnerWindow");
    expect(entry.label).toBe("thread.focusOwnerWindow");
    entry.onSelect();
    expect(owners.focusThreadOwnerWindow).toHaveBeenCalledWith("t1");
    expect(owners.openThreadInNewWindow).not.toHaveBeenCalled();
  });

  it("行标记只在有所在窗口时出现", () => {
    const { rerender } = render(<ThreadOtherWindowMark ownerWindow={null} t={t} />);
    expect(screen.queryByTestId("sidebar-thread-other-window")).toBeNull();
    rerender(<ThreadOtherWindowMark ownerWindow="main-2" t={t} />);
    expect(screen.getByTestId("sidebar-thread-other-window").getAttribute("aria-label")).toBe(
      "thread.openInOtherWindow",
    );
  });
});
