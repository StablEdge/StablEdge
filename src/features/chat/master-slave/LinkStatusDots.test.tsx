import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../../i18n";
import { LinkStatusDots } from "./LinkStatusDots";
import { LINK_DOT_STATUS_TONE, type LinkDotTone } from "./constants";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("LinkStatusDots", () => {
  it("主从状态映射到 StatusTag 五档，并用 chat-status 文字色", () => {
    const tones: LinkDotTone[] = ["idle", "run", "wait", "error"];
    render(<LinkStatusDots tones={tones} />);
    const dots = screen.getByTestId("link-status-dots").querySelectorAll("[data-tone]");
    // 报错排最前。
    expect([...dots].map((dot) => dot.getAttribute("data-status-tone"))).toEqual([
      "bad",
      "wait",
      "run",
      "off",
    ]);
    for (const dot of dots) {
      const tone = dot.getAttribute("data-tone") as LinkDotTone;
      expect(dot).toHaveClass(`text-chat-status-${LINK_DOT_STATUS_TONE[tone]}`);
      expect(dot.className).not.toMatch(/bg-danger|bg-brand|ring-brand/);
    }
  });
});
