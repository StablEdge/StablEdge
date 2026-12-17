import { afterEach, describe, expect, it, vi } from "vitest";

import { formatNameList } from "./listFormat";

const ITEMS = ["Repositories and merge requests", "CI", "Task sync"];

describe("formatNameList", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("中文用顿号分隔", () => {
    expect(formatNameList(["仓库与合并请求", "CI", "任务同步"], "zh-CN")).toBe(
      "仓库与合并请求、CI、任务同步",
    );
  });

  it("英文用逗号分隔，不出现中文顿号", () => {
    const text = formatNameList(ITEMS, "en-US");
    expect(text).toBe("Repositories and merge requests, CI, Task sync");
    expect(text).not.toContain("、");
  });

  it("只有一项时原样返回", () => {
    expect(formatNameList(["CI"], "zh-CN")).toBe("CI");
  });

  it("没有 Intl.ListFormat 时退回英文逗号", () => {
    vi.stubGlobal("Intl", { ...Intl, ListFormat: undefined });
    expect(formatNameList(ITEMS, "zh-CN")).toBe(ITEMS.join(", "));
  });
});
