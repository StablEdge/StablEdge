import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { islandThreadDisplayTitle } from "./islandThreadTitle";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const NOW = new Date(2026, 10, 11, 15, 30).getTime();
const TODAY_0905 = new Date(2026, 10, 11, 9, 5).getTime();
const EARLIER = new Date(2026, 10, 3, 18, 40).getTime();

describe("islandThreadDisplayTitle", () => {
  it("shows the resolved title (model name / first sentence / rename) as is", () => {
    expect(
      islandThreadDisplayTitle({ title: "查下明天的天气", createdAt: NOW }, NOW, "zh-CN"),
    ).toBe("查下明天的天气");
  });

  it("labels untitled threads as 新对话 · time instead of the generic island name", () => {
    const today = islandThreadDisplayTitle({ title: "", createdAt: TODAY_0905 }, NOW, "zh-CN");
    expect(today).toBe("新对话 · 09:05");
    expect(today).not.toContain("岛对话");
    // 历史硬编码的默认名同样按未命名处理。
    expect(islandThreadDisplayTitle({ title: "新对话", createdAt: TODAY_0905 }, NOW, "zh-CN")).toBe(
      "新对话 · 09:05",
    );
  });

  it("adds the date for threads created on an earlier day", () => {
    const label = islandThreadDisplayTitle({ title: "  ", createdAt: EARLIER }, NOW, "zh-CN");
    expect(label.startsWith("新对话 · ")).toBe(true);
    expect(label).toContain("11");
    expect(label).toContain("03");
    expect(label).toContain("18:40");
  });
});
