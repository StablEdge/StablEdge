/**
 * 0.4.6 设置页布局调整（L2–L6）：挪了位置、改了页名的设置项，搜索要落到新位置，不再落到旧页。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

// 这里讲的是有插件页、有沙盒联网页的系统；门禁也在 Linux 上跑（Node 的 navigator 报 Linux），
// 固定成非 Linux。Linux 上这些页搜不到见 hostPages.test.ts。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

import { i18n, initI18n } from "../../i18n";
import { SETTINGS_GROUPS } from "./navigation";
import { searchSettingsEntries } from "./settingsSearch";

const translate = (key: string) => i18n.t(key.includes(":") ? key : `settings:${key}`);
const TOUCHED_PAGES = new Set<string>([
  "general.chat",
  "agent.sandbox",
  "data.location",
  "data.cleanup",
  "data.export",
  "system.openWith",
  "system.plugins",
  "advanced.diagnostics",
  "advanced.sandboxNetwork",
]);
const pagesOf = (query: string) =>
  new Set(searchSettingsEntries(query, translate, false).map((hit) => hit.page));

describe("设置搜索 · 挪过位置的项", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("L4：插件数据位置、插件文件上限落到「系统与插件 › 插件」，不再落到数据与存储", () => {
    for (const query of ["插件数据位置", "插件文件上限", "单个文件上限"]) {
      const pages = pagesOf(query);
      expect(pages.has("system.plugins"), query).toBe(true);
      expect(pages.has("data.location"), query).toBe(false);
      expect(pages.has("data.cleanup"), query).toBe(false);
    }
    expect(pagesOf("空间与清理").has("data.cleanup")).toBe(true);
  });

  it("L5：导出对话数据落到「高级与诊断 › 诊断」，数据找回页改了名", () => {
    const pages = pagesOf("导出对话数据");
    expect(pages.has("advanced.diagnostics")).toBe(true);
    expect(pages.has("data.export")).toBe(false);
    expect(pagesOf("数据找回").has("data.export")).toBe(true);
  });

  it("L3：文件同步、文件树落到「系统与插件 › 打开方式」", () => {
    for (const query of ["文件同步", "文件树", "自动同步外部文件改动"]) {
      const pages = pagesOf(query);
      expect(pages.has("system.openWith"), query).toBe(true);
      expect(pages.has("general.chat"), query).toBe(false);
    }
  });

  it("L2 / L6：新小节名和新页名都能搜到", () => {
    expect(pagesOf("对话布局").has("general.chat")).toBe(true);
    expect(pagesOf("发送与回复").has("general.chat")).toBe(true);
    expect(pagesOf("子代理工作区").has("agent.sandbox")).toBe(true);
    expect(pagesOf("Skill 脚本沙箱联网").has("advanced.sandboxNetwork")).toBe(true);
  });

  it("动过的页登记的词条都有中文文案（没有漏键）", () => {
    for (const group of SETTINGS_GROUPS) {
      for (const page of group.pages.filter((item) => TOUCHED_PAGES.has(item.id))) {
        for (const key of page.search) {
          const full = key.includes(":") ? key : `settings:${key}`;
          expect(i18n.exists(full), `${page.id} · ${key}`).toBe(true);
        }
      }
    }
  });
});
