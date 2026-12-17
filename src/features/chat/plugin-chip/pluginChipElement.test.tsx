import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetCapabilitySnapshot,
  resetPluginIconCache,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import {
  PLUGIN_CHIP_DATA_ATTR,
  PLUGIN_CHIP_I18N,
  PLUGIN_CHIP_STATE_ATTR,
  PLUGIN_CHIP_STATUS,
} from "./constants";
import { createPluginChipElement } from "./pluginChipElement";
import { parsePluginChipRef } from "./pluginChipRef";
import {
  seedPlugins,
  testAttachment,
  testChip,
  testPluginRecord,
  TEST_PLUGIN_ID,
} from "./pluginChipTestFixtures";

vi.mock("../../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("./pluginChipHost", () => ({
  resolvePluginChip: vi.fn(),
  listPluginChatChips: vi.fn(() => Promise.resolve([])),
}));

const HOSTILE_SVG = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' onload='x()'/>";

beforeEach(() => {
  seedPlugins([testPluginRecord()]);
});

afterEach(() => {
  vi.restoreAllMocks();
  resetCapabilitySnapshot();
  resetPluginIconCache();
  document.body.innerHTML = "";
});

describe("createPluginChipElement", () => {
  it("插件 SVG 图标只走 <img src>，从不经 innerHTML 内联", () => {
    const setter = vi.spyOn(Element.prototype, "innerHTML", "set");
    const chip = createPluginChipElement(testChip({ iconDataUrl: HOSTILE_SVG }));
    const imgs = Array.from(chip.querySelectorAll("img"));
    expect(imgs.map((img) => img.getAttribute("src"))).toContain(HOSTILE_SVG);
    for (const [html] of setter.mock.calls) {
      expect(String(html)).not.toContain("onload");
      expect(String(html)).not.toContain(HOSTILE_SVG);
    }
    expect(chip.querySelector("[onload]")).toBeNull();
  });

  it("label 里的 HTML 按纯文本显示", () => {
    const chip = createPluginChipElement(testChip({ label: "<b>粗</b><img src=x>" }));
    // label 先按 marker 口径清洗尖括号，再一律 textContent：既不产生元素，也不丢字。
    expect(chip.querySelector("b")).toBeNull();
    expect(chip.querySelector("img")).toBeNull();
    expect(chip.textContent).toContain("粗");
    expect(chip.textContent).toContain("img src=x");
    const ref = parsePluginChipRef(chip.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
    expect(ref?.pluginId).toBe(TEST_PLUGIN_ID);
  });

  it("不可编辑、可用、无「未验证」角标；不挂原生 title（内容在悬停卡里）", () => {
    const chip = createPluginChipElement(testChip());
    expect(chip.getAttribute("contenteditable")).toBe("false");
    expect(chip.getAttribute(PLUGIN_CHIP_STATE_ATTR)).toBe(PLUGIN_CHIP_STATUS.OK);
    expect(chip.title).toBe("");
    expect(chip.textContent).not.toContain(PLUGIN_CHIP_I18N.UNVERIFIED);
  });

  it("引用记下放入时的是否签名、插件名与附件 storedPath", () => {
    const chip = createPluginChipElement(
      testChip({ verified: false, attachments: [testAttachment("f1"), testAttachment("f2")] }),
    );
    const ref = parsePluginChipRef(chip.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
    expect(ref).toMatchObject({
      verified: false,
      pluginName: "示例插件",
      files: ["C:/att/f1.txt", "C:/att/f2.txt"],
    });
  });

  it("未签名插件加「未验证」角标", () => {
    const chip = createPluginChipElement(testChip({ verified: false }));
    expect(chip.textContent).toContain(PLUGIN_CHIP_I18N.UNVERIFIED);
  });

  it("插件已停用：虚线灰样式", () => {
    seedPlugins([testPluginRecord(TEST_PLUGIN_ID, "disabled")]);
    const chip = createPluginChipElement(testChip());
    expect(chip.getAttribute(PLUGIN_CHIP_STATE_ATTR)).toBe(PLUGIN_CHIP_STATUS.DISABLED);
    expect(chip.className).toContain("border-dashed");
  });

  it("插件已卸载：保留文字、置灰", () => {
    seedPlugins([]);
    const chip = createPluginChipElement(testChip());
    expect(chip.getAttribute(PLUGIN_CHIP_STATE_ATTR)).toBe(PLUGIN_CHIP_STATUS.REMOVED);
    expect(chip.textContent).toContain("月报");
    expect(chip.className).toContain("border-dashed");
  });
});
