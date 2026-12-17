/** 来源图标（界面稿 5）：渠道复用现有品牌图并换成单色，自家来源用折纸燕子，燕子边长按设备像素取整。 */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { issueRecord } from "../issueTestFixtures";
import { SOURCE_TAG_KEYS, type SourceTagKey } from "./filterConstants";
import { issueRow } from "./groupRows";
import { SourceIcon } from "./SourceIcon";
import { foldIconSize, SOURCE_ICON_OF, SOURCE_ICON_SIZE } from "./sourceIconConstants";
import { SourceTag } from "./SourceTag";

function iconOf(tag: SourceTagKey): HTMLElement {
  const { container } = render(<SourceIcon tag={tag} />);
  const icon = container.querySelector<HTMLElement>("[data-source-icon]");
  if (!icon) throw new Error("没有画出来源图标");
  return icon;
}

describe("SourceIcon", () => {
  it("每一种来源都有图标", () => {
    for (const tag of SOURCE_TAG_KEYS) expect(SOURCE_ICON_OF[tag]).toBeDefined();
  });

  it("飞书用远端控制的渠道图标，GitHub 用内置品牌图，都是 14px 单色", () => {
    const feishu = iconOf("feishu");
    expect(feishu.dataset.sourceIcon).toBe("channel");
    expect(feishu.querySelector("[data-brand='lark']")).not.toBeNull();
    const github = iconOf("github");
    expect(github.dataset.sourceIcon).toBe("brand");
    const svg = github.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe(String(SOURCE_ICON_SIZE));
    expect(svg?.getAttribute("fill")).toBe("currentColor");
  });

  it("Agent、同事、团队指派、本人用折纸燕子，读屏不读图标", () => {
    for (const tag of ["agent", "colleague", "team", "self"] as const) {
      const icon = iconOf(tag);
      expect(icon.dataset.sourceIcon).toBe("swallow");
      expect(icon.querySelector("[data-fold-swallow]")).not.toBeNull();
      expect(icon.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("归到外部平台的来源用通用图标", () => {
    const icon = iconOf("external");
    expect(icon.dataset.sourceIcon).toBe("generic");
    expect(icon.querySelector("svg")).not.toBeNull();
  });

  it("燕子每格取整数个设备像素：100% 16px、125% 12.8px、150% 16px、200% 16px", () => {
    expect(foldIconSize(SOURCE_ICON_SIZE, 1)).toBe(16);
    expect(foldIconSize(SOURCE_ICON_SIZE, 1.25)).toBeCloseTo(12.8);
    expect(foldIconSize(SOURCE_ICON_SIZE, 1.5)).toBe(16);
    expect(foldIconSize(SOURCE_ICON_SIZE, 2)).toBe(16);
  });

  it("列表标签里图标在文字前", () => {
    const { container } = render(<SourceTag row={issueRow(issueRecord({ source: "agent" }))} />);
    const icon = container.querySelector("[data-source-icon]");
    expect(icon).not.toBeNull();
    expect(icon?.previousSibling).toBeNull();
  });
});
