import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import zhSettings from "../../../../i18n/locales/zh-CN/settings.json";
import { ForgeCliCheckNote, forgeCliCheckNoteKey } from "./ForgeCliCheckNote";

const REASON_WORDING = {
  not_installed: "没有找到",
  timeout: "没有响应",
  failed: "无法运行",
} as const;

describe("跟随 GitHub CLI 登录的账号：核对不了 gh 时的提示（Q-165）", () => {
  it.each([null, undefined])("没有这个状态（%s）时不渲染", (issue) => {
    expect(forgeCliCheckNoteKey(issue)).toBeNull();
    const { container } = render(<ForgeCliCheckNote issue={issue} />);
    expect(container.firstChild).toBeNull();
  });

  it.each(["not_installed", "timeout", "failed"] as const)(
    "%s：写明核对不了、原因，以及还在沿用上次读到的令牌",
    (issue) => {
      const key = forgeCliCheckNoteKey(issue);
      expect(key).toBe(`forge.cliCheck.${issue}`);
      const copy = (zhSettings as Record<string, string>)[key ?? ""];
      expect(copy).toContain("无法核对 GitHub CLI 的登录状态");
      expect(copy).toContain(REASON_WORDING[issue]);
      expect(copy).toContain("沿用上次读到的令牌");
      render(<ForgeCliCheckNote issue={issue} />);
      const note = screen.getByTestId("forge-cli-check-note");
      expect(note.textContent).toBe(key);
      expect(note.getAttribute("data-issue")).toBe(issue);
    },
  );
});
