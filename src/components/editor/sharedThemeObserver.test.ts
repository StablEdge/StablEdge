// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSharedThemeObserver } from "./sharedThemeObserver";

describe("createSharedThemeObserver", () => {
  it("多个使用者共用一个观察器，切主题只回调一次，全部释放后摘掉", async () => {
    const onChange = vi.fn();
    const shared = createSharedThemeObserver(onChange);
    const releases = [shared.retain(), shared.retain(), shared.retain()];
    expect(shared.isActive()).toBe(true);

    document.documentElement.classList.add("dark");
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);

    releases[0]();
    releases[0]();
    releases[1]();
    expect(shared.isActive()).toBe(true);
    releases[2]();
    expect(shared.isActive()).toBe(false);

    document.documentElement.classList.remove("dark");
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
