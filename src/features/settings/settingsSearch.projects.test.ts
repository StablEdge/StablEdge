// @vitest-environment jsdom
// settingsPages 经 flavor/teamMessages 带进消息中心和 antd 的 x-markdown，node 环境下加载不了（D12b 门禁报的 SyntaxError）。
/**
 * 0.4.7 归档：设置新增「项目」分组（在「通用」后面），两页「项目」「已归档对话」；搜索能落到这两页。
 */
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../i18n";
import { SETTINGS_GROUPS } from "./navigation";
import { SETTINGS_GROUP_ICONS, SETTINGS_PAGE_PANELS } from "./settingsPages";
import { searchSettingsEntries, settingsHitPath } from "./settingsSearch";

const translate = (key: string) => i18n.t(key.includes(":") ? key : `settings:${key}`);
const hits = (query: string) => searchSettingsEntries(query, translate, false);

describe("设置「项目」分组", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("紧跟在「通用」后面，两页依次是 项目 / 已归档对话，面板与图标都已登记", () => {
    const ids = SETTINGS_GROUPS.map((group) => group.id);
    expect(ids[ids.indexOf("general") + 1]).toBe("projects");
    const group = SETTINGS_GROUPS.find((item) => item.id === "projects");
    expect(group?.pages.map((page) => page.id)).toEqual([
      "projects.list",
      "projects.archivedThreads",
    ]);
    expect(SETTINGS_PAGE_PANELS["projects.list"]).toBeTypeOf("function");
    expect(SETTINGS_PAGE_PANELS["projects.archivedThreads"]).toBeTypeOf("function");
    expect(SETTINGS_GROUP_ICONS.projects).toBeTruthy();
  });

  it("页名不等于组名：第一页叫「全部项目」（12-01）", () => {
    expect(translate("nav.page.projects.list")).toBe("全部项目");
    expect(translate("nav.page.projects.list")).not.toBe(translate("nav.group.projects"));
  });

  it("搜「已归档对话」命中页名，路径是 项目 › 已归档对话", () => {
    const page = hits("已归档对话").find((hit) => hit.kind === "page");
    expect(page?.page).toBe("projects.archivedThreads");
    expect(page && settingsHitPath(page)).toBe("项目 › 已归档对话");
  });

  it("搜「归档」「彻底删除」「删除项目」能落到对应页", () => {
    const pagesOf = (query: string) => new Set(hits(query).map((hit) => hit.page));
    expect(pagesOf("归档项目").has("projects.list")).toBe(true);
    expect(pagesOf("恢复已归档的对话").has("projects.archivedThreads")).toBe(true);
    expect(pagesOf("彻底删除").has("projects.archivedThreads")).toBe(true);
    expect(pagesOf("删除项目").has("projects.list")).toBe(true);
  });

  it("登记的词条都有中文文案（没有漏键）", () => {
    for (const group of SETTINGS_GROUPS.filter((item) => item.id === "projects")) {
      for (const page of group.pages) {
        for (const key of page.search) {
          expect(i18n.exists(`settings:${key}`), key).toBe(true);
        }
      }
    }
  });
});
