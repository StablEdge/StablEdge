/**
 * 本系统做不了的设置页和设置小节（`hostPages.ts`）：导航、可见页清单、深链落点、搜索结果都要跟着藏。
 * 宿主平台在这里显式切换，在哪个系统上跑都查同一份。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import {
  AUTOSTART_ENTRY,
  EXAMPLE_PLUGIN_CARDS_ENTRY,
  hostHasEntry,
  hostHasPage,
  ISLAND_BROWSER_ENTRY,
  PLUGIN_BLOB_QUOTA_ENTRY,
  PLUGIN_DATA_LOCATION_ENTRY,
} from "./hostPages";
import {
  SETTINGS_PAGE_IDS,
  resolveSettingsPage,
  visibleSettingsGroups,
  visibleSettingsPages,
} from "./navigation";
import { searchSettingsEntries } from "./settingsSearch";

/** 清除浏览数据：宿主在 Linux 上也能清（内嵌网页标签和专用 Chrome 两份），各系统都显示。 */
const CLEAR_PAGE = "browser.clear";
const CLEAR_PAGE_HIT = `${CLEAR_PAGE}:browser.clearData.title`;
/** Windows 沙盒联网：只有 Windows 有这个组件，Linux 上这一页是空的，不显示。 */
const WINDOWS_SANDBOX_NETWORK_PAGE = "advanced.sandboxNetwork";
/** 沙箱状态：宿主只在 Linux 上探测，只有 Linux 有这一页。 */
const LINUX_SANDBOX_STATUS_PAGE = "advanced.sandboxStatus";
const LINUX_SANDBOX_STATUS_HIT = `${LINUX_SANDBOX_STATUS_PAGE}:agent.sandboxStatus.title`;
/** 只和插件有关的页：不开放插件时不显示；图形版在所有系统上都开放（Linux 也一样，用户 11-23 15:5x 更正）。 */
const PLUGIN_PAGES = ["system.plugins", "advanced.pluginDev"];
const LINUX_HIDDEN_PAGES = [WINDOWS_SANDBOX_NETWORK_PAGE];

function visibleIds(): string[] {
  return visibleSettingsPages(false).map((page) => page.id);
}

beforeEach(() => {
  host.linux = false;
});

describe("hostHasPage", () => {
  it("只在 Linux 上去掉登记的页，清除浏览数据等其它页不受影响", () => {
    expect(hostHasPage(CLEAR_PAGE, true)).toBe(true);
    expect(hostHasPage(CLEAR_PAGE, false)).toBe(true);
    expect(hostHasPage(WINDOWS_SANDBOX_NETWORK_PAGE, true, true)).toBe(false);
    expect(hostHasPage(WINDOWS_SANDBOX_NETWORK_PAGE, false)).toBe(true);
    expect(hostHasPage("browser.search", true)).toBe(true);
  });

  it("不传平台时按本机判定", () => {
    expect(hostHasPage(WINDOWS_SANDBOX_NETWORK_PAGE)).toBe(true);
    expect(hostHasPage(CLEAR_PAGE)).toBe(true);
    host.linux = true;
    expect(hostHasPage(WINDOWS_SANDBOX_NETWORK_PAGE)).toBe(false);
    expect(hostHasPage(CLEAR_PAGE)).toBe(true);
  });
});

describe("设置导航按宿主系统藏页", () => {
  it("非 Linux：除了只有 Linux 才有的「沙箱状态」，登记的页全部可见", () => {
    expect(visibleIds()).toEqual(
      SETTINGS_PAGE_IDS.filter((id) => id !== LINUX_SANDBOX_STATUS_PAGE),
    );
  });

  it("Linux：只少「Windows 沙盒联网」，两张插件页都在，浏览器分组四页都在（含清除浏览数据）", () => {
    host.linux = true;
    expect(visibleIds()).toEqual(
      SETTINGS_PAGE_IDS.filter((id) => !LINUX_HIDDEN_PAGES.includes(id)),
    );
    const browser = visibleSettingsGroups(false).find((group) => group.id === "browser");
    expect(browser?.pages.map((page) => page.id)).toEqual([
      "browser.search",
      "browser.identity",
      "browser.agent",
      CLEAR_PAGE,
    ]);
  });

  it("Linux：清除浏览数据的深链和「上次停留的页」原样落到这一页，搜得到；Windows 沙盒联网落到同组第一页", () => {
    host.linux = true;
    expect(resolveSettingsPage(CLEAR_PAGE, undefined, false)).toBe(CLEAR_PAGE);
    expect(resolveSettingsPage("last", CLEAR_PAGE, false)).toBe(CLEAR_PAGE);
    expect(
      searchSettingsEntries("browser.clearData", (key) => key, false).map((hit) => hit.key),
    ).toContain(CLEAR_PAGE_HIT);
    expect(resolveSettingsPage(WINDOWS_SANDBOX_NETWORK_PAGE, undefined, false)).toBe(
      "advanced.diagnostics",
    );
  });

  it("团队页开关照旧生效，两种过滤可以叠加", () => {
    const teamOnly = visibleSettingsPages(false).filter((page) => page.teamOnly);
    expect(teamOnly.length).toBeGreaterThan(0);
    host.linux = true;
    const ids = visibleSettingsPages(true).map((page) => page.id);
    expect(ids).not.toContain(WINDOWS_SANDBOX_NETWORK_PAGE);
    expect(ids).toContain(CLEAR_PAGE);
    for (const page of teamOnly) expect(ids).not.toContain(page.id);
  });
});

describe("插件页和插件小节跟着「开不开放插件」走；Linux 图形版开放", () => {
  it("hostHasPage：插件页跟着「开不开放插件」走，和是不是 Linux 分开判", () => {
    for (const page of PLUGIN_PAGES) {
      expect(hostHasPage(page, false)).toBe(true);
      expect(hostHasPage(page, true)).toBe(true);
      expect(hostHasPage(page, true, false)).toBe(false);
      expect(hostHasPage(page, false, false)).toBe(false);
    }
    expect(hostHasPage("system.terminal", true)).toBe(true);
  });

  it("Linux：系统、高级两组里插件页都在，只少 Windows 沙盒联网", () => {
    host.linux = true;
    const pagesOf = (groupId: string) =>
      visibleSettingsGroups(false)
        .find((group) => group.id === groupId)
        ?.pages.map((page) => page.id);
    expect(pagesOf("system")).toEqual(
      expect.arrayContaining(["system.plugins", "system.terminal"]),
    );
    expect(pagesOf("advanced")).toEqual(
      expect.arrayContaining(["advanced.pluginDev", LINUX_SANDBOX_STATUS_PAGE]),
    );
    expect(pagesOf("advanced")).not.toContain(WINDOWS_SANDBOX_NETWORK_PAGE);
  });

  it("Linux：指向插件页的深链原样落到这一页", () => {
    host.linux = true;
    expect(resolveSettingsPage("system.plugins", undefined, false)).toBe("system.plugins");
    expect(resolveSettingsPage("advanced.pluginDev", undefined, false)).toBe("advanced.pluginDev");
  });

  it("hostHasEntry：数据与存储里的两块插件小节、示例卡里的插件卡开关只在不开放插件时藏", () => {
    const entries = [
      PLUGIN_DATA_LOCATION_ENTRY,
      PLUGIN_BLOB_QUOTA_ENTRY,
      EXAMPLE_PLUGIN_CARDS_ENTRY,
    ];
    for (const entry of entries) {
      expect(hostHasEntry(entry, false)).toBe(true);
      expect(hostHasEntry(entry, true)).toBe(true);
      expect(hostHasEntry(entry, true, false)).toBe(false);
    }
  });

  it("Linux：设置内搜索同样搜得到插件页和插件小节的词条", () => {
    const pluginHits = () =>
      searchSettingsEntries("kb:plugins.", (key) => key, false).map((hit) => hit.key);
    // 两块插件存储小节 12-01 起收回「系统与插件 › 插件」（domode），不再挂在数据与存储下。
    const locationHit = `system.plugins:${PLUGIN_DATA_LOCATION_ENTRY}`;
    const quotaHit = `system.plugins:${PLUGIN_BLOB_QUOTA_ENTRY}`;
    const installHit = "system.plugins:kb:plugins.settings.installTitle";
    const studioHit = "advanced.pluginDev:kb:plugins.creator.studioTitle";
    expect(pluginHits()).toEqual(
      expect.arrayContaining([locationHit, quotaHit, installHit, studioHit]),
    );
    host.linux = true;
    expect(pluginHits()).toEqual(
      expect.arrayContaining([locationHit, quotaHit, installHit, studioHit]),
    );
  });

  it("Linux：通用 › 对话 里同样搜得到「显示插件提供的卡片」和待办卡", () => {
    const exampleHits = () =>
      searchSettingsEntries("general.chat.examples.", (key) => key, false).map((hit) => hit.key);
    const pluginCardsHit = `general.chat:${EXAMPLE_PLUGIN_CARDS_ENTRY}`;
    const todoHit = "general.chat:general.chat.examples.todo.title";
    expect(exampleHits()).toEqual(expect.arrayContaining([pluginCardsHit, todoHit]));
    host.linux = true;
    expect(exampleHits()).toContain(pluginCardsHit);
    expect(exampleHits()).toContain(todoHit);
  });
});

describe("只有 Linux 才有的页", () => {
  const statusHits = () =>
    searchSettingsEntries("agent.sandboxStatus", (key) => key, false).map((hit) => hit.key);

  it("hostHasPage：沙箱状态只在 Linux 上有，和开不开放插件无关", () => {
    expect(hostHasPage(LINUX_SANDBOX_STATUS_PAGE, true)).toBe(true);
    expect(hostHasPage(LINUX_SANDBOX_STATUS_PAGE, true, true)).toBe(true);
    expect(hostHasPage(LINUX_SANDBOX_STATUS_PAGE, false)).toBe(false);
    expect(hostHasPage(LINUX_SANDBOX_STATUS_PAGE, false, false)).toBe(false);
  });

  it("非 Linux：导航里没有、搜不到，深链落到同组第一页", () => {
    expect(visibleIds()).not.toContain(LINUX_SANDBOX_STATUS_PAGE);
    expect(statusHits()).not.toContain(LINUX_SANDBOX_STATUS_HIT);
    expect(resolveSettingsPage(LINUX_SANDBOX_STATUS_PAGE, undefined, false)).toBe(
      "advanced.diagnostics",
    );
    expect(resolveSettingsPage("last", LINUX_SANDBOX_STATUS_PAGE, false)).toBe(
      "advanced.diagnostics",
    );
  });

  it("Linux：导航里有、搜得到，深链原样落到这一页", () => {
    host.linux = true;
    expect(visibleIds()).toContain(LINUX_SANDBOX_STATUS_PAGE);
    expect(statusHits()).toContain(LINUX_SANDBOX_STATUS_HIT);
    expect(resolveSettingsPage(LINUX_SANDBOX_STATUS_PAGE, undefined, false)).toBe(
      LINUX_SANDBOX_STATUS_PAGE,
    );
  });
});

describe("本系统不显示的设置小节", () => {
  /** 翻译函数原样返回键，按键名搜；只看命中的词条。 */
  const itemKeys = (query: string) =>
    searchSettingsEntries(query, (key) => key, false)
      .filter((hit) => hit.kind === "item")
      .map((hit) => hit.key);

  it("hostHasEntry 只在 Linux 上去掉登记的词条", () => {
    expect(hostHasEntry(ISLAND_BROWSER_ENTRY, true)).toBe(false);
    expect(hostHasEntry("island.browser.title", true)).toBe(false);
    expect(hostHasEntry(ISLAND_BROWSER_ENTRY, false)).toBe(true);
    expect(hostHasEntry("browser.agent.title", true)).toBe(true);
  });

  it("非 Linux：「岛里可用的浏览器」两条词条都能搜到", () => {
    expect(itemKeys("island.browser")).toEqual([
      "browser.agent:island.browser.section",
      "browser.agent:island.browser.title",
    ]);
  });

  it("Linux：这两条搜不到，同一页的其它词条照旧", () => {
    host.linux = true;
    expect(itemKeys("island.browser")).toEqual([]);
    expect(itemKeys("browser.agent.loginMode")).toEqual([
      "browser.agent:browser.agent.loginMode.title",
    ]);
  });

  it("「开机启动」：非 Linux 搜得到，Linux 搜不到，同一页的「关闭主窗口时」照旧", () => {
    const autostartHit = `general.window:${AUTOSTART_ENTRY}`;
    expect(hostHasEntry(AUTOSTART_ENTRY, false)).toBe(true);
    expect(hostHasEntry(AUTOSTART_ENTRY, true)).toBe(false);
    expect(hostHasEntry(AUTOSTART_ENTRY, true, true)).toBe(false);
    expect(itemKeys(AUTOSTART_ENTRY)).toEqual([autostartHit]);
    host.linux = true;
    expect(itemKeys(AUTOSTART_ENTRY)).toEqual([]);
    expect(itemKeys("system.closeBehavior.title")).toEqual([
      "general.window:system.closeBehavior.title",
    ]);
  });
});
