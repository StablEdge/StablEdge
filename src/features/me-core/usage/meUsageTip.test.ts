import { describe, expect, it } from "vitest";
import { usageAmountParts, usageAmountPartsCompact, usageDateText } from "./meUsageFormat";
import { placeUsageTip } from "./meUsageTipPlacement";

const VIEW = { width: 1000, height: 800 };
const TIP = { width: 200, height: 90 };

describe("placeUsageTip", () => {
  it("sits above the cell, centred", () => {
    const pos = placeUsageTip({ left: 500, right: 512, top: 400, bottom: 412 }, TIP, "top", VIEW);
    expect(pos).toEqual({ left: 406, top: 302 });
  });

  it("flips below when there is no room above", () => {
    const pos = placeUsageTip({ left: 500, right: 512, top: 40, bottom: 52 }, TIP, "top", VIEW);
    expect(pos.top).toBe(60);
  });

  it("pulls back inside near the left and right edges", () => {
    expect(
      placeUsageTip({ left: 2, right: 14, top: 400, bottom: 412 }, TIP, "top", VIEW).left,
    ).toBe(8);
    expect(
      placeUsageTip({ left: 990, right: 1000, top: 400, bottom: 412 }, TIP, "top", VIEW).left,
    ).toBe(792);
  });

  it("goes to the right of the anchor, bottom aligned, and stays on screen", () => {
    const pos = placeUsageTip({ left: 16, right: 300, top: 700, bottom: 708 }, TIP, "right", VIEW);
    expect(pos).toEqual({ left: 308, top: 626 });
    const low = placeUsageTip({ left: 16, right: 300, top: 790, bottom: 798 }, TIP, "right", VIEW);
    expect(low.top).toBe(702);
    const flip = placeUsageTip(
      { left: 600, right: 900, top: 400, bottom: 408 },
      TIP,
      "right",
      VIEW,
    );
    expect(flip.left).toBe(392);
  });
});

describe("format", () => {
  it("writes the full date with the weekday after a space", () => {
    expect(usageDateText(new Date(2026, 11, 14), "zh-CN")).toBe("2026年12月14日 周一");
  });

  it("shows 0 in the fallback currency when nothing is priced", () => {
    expect(usageAmountParts({ amounts: [] }, "CNY", "zh-CN")).toEqual(["¥0"]);
  });

  it("puts the unpriced label first when some calls have no price, and shows only it when none do", () => {
    const priced = [{ currency: "CNY", amount: "0.0002" }];
    expect(usageAmountParts({ amounts: priced, unpriced: 103 }, "CNY", "zh-CN", "未定价")).toEqual([
      "未定价",
      "¥0.0002",
    ]);
    expect(usageAmountParts({ amounts: [], unpriced: 3 }, "CNY", "zh-CN", "未定价")).toEqual([
      "未定价",
    ]);
    expect(usageAmountParts({ amounts: priced, unpriced: 0 }, "CNY", "zh-CN", "未定价")).toEqual([
      "¥0.0002",
    ]);
    expect(usageAmountParts({ amounts: [], unpriced: 3 }, "CNY", "zh-CN")).toEqual(["¥0"]);
  });

  it("compact form marks unpriced calls with a trailing + and drops the amount when nothing is priced", () => {
    const priced = [{ currency: "CNY", amount: "0.0004" }];
    expect(usageAmountPartsCompact({ amounts: priced, unpriced: 2 }, "CNY", "en-US")).toEqual([
      "¥0.0004+",
    ]);
    expect(usageAmountPartsCompact({ amounts: [], unpriced: 2 }, "CNY", "en-US")).toEqual([]);
    expect(usageAmountPartsCompact({ amounts: priced, unpriced: 0 }, "CNY", "en-US")).toEqual([
      "¥0.0004",
    ]);
    expect(usageAmountPartsCompact({ amounts: [], unpriced: 0 }, "CNY", "zh-CN")).toEqual(["¥0"]);
  });
});
