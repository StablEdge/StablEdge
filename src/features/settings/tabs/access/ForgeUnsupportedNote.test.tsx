import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import zhSettings from "../../../../i18n/locales/zh-CN/settings.json";
import { forgeUnsupportedNoteKey } from "./forgeUnsupported";
import { ForgeUnsupportedNote } from "./ForgeUnsupportedNote";

describe("代码托管账号：暂不支持的功能（A5）", () => {
  it("GitHub 全部支持，不出说明", () => {
    expect(forgeUnsupportedNoteKey("github")).toBeNull();
    const { container } = render(<ForgeUnsupportedNote platform="github" />);
    expect(container.firstChild).toBeNull();
  });

  it.each(["gitlab", "gitee"] as const)("%s 写明任务同步和派任务进来暂不支持", (platform) => {
    const key = forgeUnsupportedNoteKey(platform);
    expect(key).toBe(`forge.unsupported.${platform}`);
    const copy = (zhSettings as Record<string, string>)[key ?? ""];
    expect(copy).toContain("暂不支持");
    expect(copy).toContain("任务同步");
    render(<ForgeUnsupportedNote platform={platform} />);
    expect(screen.getByTestId("forge-unsupported-note").textContent).toBe(key);
  });
});
