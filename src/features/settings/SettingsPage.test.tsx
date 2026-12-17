/**
 * SettingsPage 两级导航、搜索与深链测试。
 *
 * 只锁导航本身：各二级页面板都会在 mount 时触达真实数据通道（themeStore / invokeCmd /
 * configStore / sidecar …），这里把 `settingsPages` 的面板表整体换成占位，渲染出页 id，
 * 本测试就不会退化成"顺手测了所有子页"。面板表的完整性由类型保证（Record<SettingsPageId>）。
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n } from "../../i18n";
import { useUiPreferences } from "../../stores/uiPreferencesStore";

const edition = vi.hoisted(() => ({ hideTeamOnly: false }));
vi.mock("./edition", () => ({ isTeamOnlyHidden: () => edition.hideTeamOnly }));
// 这里锁整棵导航，在哪个系统上跑都一样；各系统不显示哪些页由 `hostPages.test.ts` 查。
vi.mock("./hostPages", () => ({ hostHasPage: () => true, hostHasEntry: () => true }));

vi.mock("./settingsPages", async () => {
  const { SETTINGS_PAGE_IDS, settingsPageInfo } = await import("./navigation");
  const { i18n } = await import("../../i18n");
  // 每页按登记的搜索词条渲染出「行」（行外壳 → 标签列 → 标题，和 SettingsRow 一样深），
  // 搜索跳过去后就能断言哪一行被高亮。
  const rows = (id: (typeof SETTINGS_PAGE_IDS)[number]) =>
    settingsPageInfo(id).search.map((key) => (
      <div key={key} data-testid={`fixture-row:${key}`}>
        <div>
          <div>{i18n.t(key.includes(":") ? key : `settings:${key}`)}</div>
        </div>
      </div>
    ));
  const panels = Object.fromEntries(
    SETTINGS_PAGE_IDS.map((id) => [
      id,
      () => (
        <div data-testid="page-content">
          <span>{id}-stub</span>
          {rows(id)}
        </div>
      ),
    ]),
  );
  const icons = new Proxy({}, { get: () => <span /> });
  return { SETTINGS_PAGE_PANELS: panels, SETTINGS_GROUP_ICONS: icons };
});

import {
  FIRST_SETTINGS_PAGE,
  PREF_KEY_SETTINGS_LAST_PAGE,
  SETTINGS_PAGE_IDS,
  legacySettingsPage,
  resolveSettingsPage,
  resolveSettingsTab,
  visibleSettingsGroups,
  type SettingsPageId,
} from "./navigation";
import { SettingsPage } from "./SettingsPage";

const content = () => screen.getByTestId("page-content");

function groupButton(name: string | RegExp) {
  return within(screen.getByRole("navigation", { name: "设置导航" })).getByRole("button", {
    name,
  });
}

async function resetSettingsPageTest() {
  await initI18n("zh-CN");
  edition.hideTeamOnly = false;
  useUiPreferences.setState({ values: {}, set: vi.fn() } as never);
}

/** 按层级找导航项（分组名和页名早年有重名，如「项目 › 项目」，12-01 已改「全部项目」）。 */
function navButton(name: string, kind: "group" | "page") {
  const nav = screen.getByRole("navigation", { name: "设置导航" });
  const hit = within(nav)
    .getAllByRole("button", { name })
    .find((button) => button.dataset.settingsNav === kind);
  if (!hit) throw new Error(`settings nav ${kind} button not found: ${name}`);
  return hit;
}

/** 改版前的每个一级 tab key 与它在新结构里的落点（设计稿「原：」标注）。 */
const LEGACY_LANDING: Record<string, SettingsPageId> = {
  general: "general.appearance",
  island: "general.island",
  model: "agent.model",
  agent: "agent.safety",
  secretEnv: "connect.secretEnv",
  memoryPrompts: "memory.memory",
  plugins: "system.plugins",
  storage: "data.usage",
  dataRecovery: "data.export",
  files: "data.export",
  openWith: "system.openWith",
  browser: "browser.search",
  remote: "connect.ssh",
  access: "connect.overview",
  remoteControl: "connect.overview",
  system: "system.terminal",
  about: "about",
};

describe("SettingsPage", () => {
  beforeEach(resetSettingsPageTest);

  it("没有上次位置时落到「通用 › 语言与外观」；不出组名小字和页名大标题，页名只给读屏（12-17 Q-614）", () => {
    render(<SettingsPage />);
    expect(content()).toHaveTextContent("general.appearance-stub");
    expect(screen.queryByTestId("settings-page-header")).toBeNull();
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    expect(screen.getByRole("region", { name: "语言与外观" })).toContainElement(content());
  });

  it("左栏全部展开：10 个分组小标题不可点，所有页都在；「高级与诊断」前有分隔线", () => {
    render(<SettingsPage />);
    const nav = screen.getByRole("navigation", { name: "设置导航" });
    const groups = within(nav).getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "通用",
      "项目",
      "模型与 Agent",
      "记忆与提示词",
      "浏览器",
      "连接与账号",
      "数据与存储",
      "系统与插件",
      "高级与诊断",
      "关于",
    ]);
    expect(within(nav).getAllByRole("separator")).toHaveLength(1);
    // 分组名只是小标题；只有一页的「关于」整行就是入口。没有任何可折叠的项。
    expect(within(nav).queryByRole("button", { name: "通用" })).toBeNull();
    expect(groupButton("关于")).toBeTruthy();
    expect(nav.querySelector("[aria-expanded]")).toBeNull();
    const pages = within(nav)
      .getAllByRole("button")
      .filter((button) => button.dataset.settingsNav === "page");
    expect(pages).toHaveLength(SETTINGS_PAGE_IDS.length);
    expect(within(nav).getByRole("button", { name: "Agent 用浏览器" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "语言与外观" })).toBeTruthy();
  });

  it("每个二级页都能从左栏点到，切换时记住位置并回调外部", async () => {
    const setPref = vi.fn();
    useUiPreferences.setState({ values: {}, set: setPref } as never);
    const onTabChange = vi.fn();
    render(<SettingsPage onTabChange={onTabChange} />);
    const user = userEvent.setup();

    for (const group of visibleSettingsGroups(false)) {
      for (const page of group.pages) {
        // 只有一页的分组，入口写分组名。
        const key = group.pages.length > 1 ? `nav.page.${page.id}` : `nav.group.${group.id}`;
        await user.click(navButton(i18n.t(`settings:${key}`), "page"));
        expect(content()).toHaveTextContent(`${page.id}-stub`);
        expect(onTabChange).toHaveBeenLastCalledWith(page.id);
        if (page.id !== "about") {
          expect(setPref).toHaveBeenLastCalledWith(PREF_KEY_SETTINGS_LAST_PAGE, page.id);
        }
      }
    }
    // 导航里的页数 = 真源里的页数。
    expect(new Set(onTabChange.mock.calls.map(([id]) => id))).toEqual(new Set(SETTINGS_PAGE_IDS));
  });

  it("选中态只换底色、图标转主色，不描边不加阴影", async () => {
    render(<SettingsPage initialTab="about" />);
    const about = groupButton("关于");
    expect(about).toHaveAttribute("aria-current", "page");
    expect(about.className).toContain("bg-chat-block");
    expect(about.className).not.toMatch(/\bborder\b|shadow/);
    expect(about.querySelector("span")?.className).toContain("text-brand");
  });

  it("「危险操作」在导航上带红点", () => {
    render(<SettingsPage initialTab="data.usage" />);
    const danger = groupButton("危险操作");
    expect(within(danger).getByTestId("settings-danger-dot")).toBeTruthy();
    expect(screen.getAllByTestId("settings-danger-dot")).toHaveLength(1);
  });

  it("「关于」只有一页：读屏页名就是分组名", () => {
    render(<SettingsPage initialTab="about" />);
    expect(screen.getByRole("region", { name: "关于" })).toContainElement(content());
    expect(content()).toHaveTextContent("about-stub");
  });

  it("键盘：↑↓ 在页之间移动（跨分组、跳过小标题），Enter 打开页", async () => {
    render(<SettingsPage />);
    const user = userEvent.setup();
    groupButton("语言与外观").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(groupButton("主题"));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(groupButton("语言与外观"));
    // 通用组：语言与外观、主题、对话、岛、窗口与启动、通知（0.4.6 新加，原 >5），再下一项是「项目 › 全部项目」。
    await user.keyboard("{ArrowDown>6/}{Enter}");
    expect(content()).toHaveTextContent("projects.list-stub");
    expect(navButton("全部项目", "page")).toHaveAttribute("aria-current", "page");
  });

  it("Ctrl+F 聚焦搜索框", () => {
    render(<SettingsPage />);
    const input = screen.getByRole("searchbox", { name: "搜索设置" });
    expect(document.activeElement).not.toBe(input);
    const event = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(document.activeElement).toBe(input);
    expect(event.defaultPrevented).toBe(true);
  });

  it("搜索：结果写「标题 + 分组 › 页」，旧页签名也能搜到；点击跳过去并高亮约 1 秒", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<SettingsPage />);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const input = screen.getByRole("searchbox", { name: "搜索设置" });

      await user.type(input, "岛");
      const results = screen.getByRole("list", { name: "搜索结果" });
      expect(within(results).getAllByText("通用 › 岛").length).toBeGreaterThan(0);
      await user.clear(input);

      await user.type(input, "终端日志");
      const hit = within(screen.getByRole("list", { name: "搜索结果" })).getByRole("button", {
        name: /Agent 读终端日志/,
      });
      expect(hit).toHaveTextContent("模型与 Agent › 安全");
      await user.click(hit);

      expect(content()).toHaveTextContent("agent.safety-stub");
      expect((input as HTMLInputElement).value).toBe("");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      const row = screen.getByTestId("fixture-row:agent.terminalLogs.title");
      expect(row).toHaveAttribute("data-settings-flash");
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(row).not.toHaveAttribute("data-settings-flash");
    } finally {
      vi.useRealTimers();
    }
  });

  it("导航里叫「SSH 服务器」，不再出现「远程（SSH）」；旧名仍能搜到这一页", async () => {
    render(<SettingsPage initialTab="connect.ssh" />);
    const nav = screen.getByRole("navigation", { name: "设置导航" });
    expect(within(nav).getByRole("button", { name: "SSH 服务器" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByText("远程（SSH）")).toBeNull();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "搜索设置" }), "远程");
    const results = screen.getByRole("list", { name: "搜索结果" });
    expect(within(results).getByRole("button", { name: /SSH 服务器/ })).toHaveTextContent(
      "连接与账号 › SSH 服务器",
    );
  });

  it("复制诊断信息在「高级与诊断 › 诊断」；搜「远端控制」落到总览（原页 0.4.6 删了）", async () => {
    render(<SettingsPage />);
    const user = userEvent.setup();
    const input = screen.getByRole("searchbox", { name: "搜索设置" });
    await user.type(input, "诊断信息");
    const hit = within(screen.getByRole("list", { name: "搜索结果" })).getByRole("button", {
      name: /诊断信息/,
    });
    expect(hit).toHaveTextContent("高级与诊断 › 诊断");
    await user.clear(input);
    await user.type(input, "远端控制");
    // 「总览」页本身和它的搜索词「IM 与远端控制」各出一条，都落在 连接与账号 › 总览。
    const list = within(screen.getByRole("list", { name: "搜索结果" }));
    const hits = list.getAllByRole("button", { name: /总览/ });
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit).toHaveTextContent("连接与账号");
  });

  it("搜索没结果时给出提示", async () => {
    render(<SettingsPage />);
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "搜索设置" }), "zzzz");
    expect(screen.getByText(/没有找到/)).toBeTruthy();
  });

  it("「上次停留的页」：标题栏入口回到上次的页；「关于」不算停留位置", async () => {
    const setPref = vi.fn();
    useUiPreferences.setState({
      values: { [PREF_KEY_SETTINGS_LAST_PAGE]: "browser.clear" },
      set: setPref,
    } as never);
    const { unmount } = render(<SettingsPage initialTab="last" />);
    expect(content()).toHaveTextContent("browser.clear-stub");
    const user = userEvent.setup();
    await user.click(groupButton("密码与身份"));
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_SETTINGS_LAST_PAGE, "browser.identity");
    await user.click(groupButton("关于"));
    expect(setPref).not.toHaveBeenCalledWith(PREF_KEY_SETTINGS_LAST_PAGE, "about");
    unmount();
  });

  it("外部深链改了目标时切过去", () => {
    const { rerender } = render(<SettingsPage initialTab="general.chat" />);
    expect(content()).toHaveTextContent("general.chat-stub");
    rerender(<SettingsPage initialTab="access" />);
    expect(content()).toHaveTextContent("connect.overview-stub");
    expect(navButton("总览", "page")).toHaveAttribute("aria-current", "page");
  });

  it("团队页默认显示（个人账号也要用 GitHub 接单与同步）", () => {
    render(<SettingsPage initialTab="connect.intake" />);
    expect(content()).toHaveTextContent("connect.intake-stub");
    expect(groupButton("派任务进来")).toBeTruthy();
    expect(groupButton("任务同步")).toBeTruthy();
  });

  it("团队页开关打开（将来的 Me 版）时两页不出现、搜不到，深链落到同组第一页", async () => {
    edition.hideTeamOnly = true;
    render(<SettingsPage initialTab="connect.intake" />);
    expect(content()).toHaveTextContent("connect.overview-stub");
    const nav = screen.getByRole("navigation", { name: "设置导航" });
    expect(within(nav).queryByRole("button", { name: "派任务进来" })).toBeNull();
    expect(within(nav).queryByRole("button", { name: "任务同步" })).toBeNull();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "搜索设置" }), "任务同步");
    expect(screen.getByText(/没有找到/)).toBeTruthy();
  });
});

describe("旧 tab key 深链", () => {
  beforeEach(resetSettingsPageTest);

  it("映射表覆盖改版前全部 17 个 key（含更早的 remoteControl）", () => {
    for (const [legacy, page] of Object.entries(LEGACY_LANDING)) {
      expect(legacySettingsPage(legacy), legacy).toBe(page);
      expect(resolveSettingsTab(legacy), legacy).toBe(page);
    }
  });

  for (const [legacy, page] of Object.entries(LEGACY_LANDING)) {
    it(`「${legacy}」落到 ${page}`, () => {
      render(<SettingsPage initialTab={resolveSettingsTab(legacy)} />);
      expect(content()).toHaveTextContent(`${page}-stub`);
    });
  }

  it("新的二级页 id 原样通过；不认识的值回到上次位置 / 第一页", () => {
    for (const id of SETTINGS_PAGE_IDS) expect(resolveSettingsTab(id)).toBe(id);
    expect(resolveSettingsTab("nope")).toBe("last");
    expect(resolveSettingsTab(undefined)).toBe("last");
    expect(resolveSettingsPage("nope", undefined, false)).toBe(FIRST_SETTINGS_PAGE);
    expect(resolveSettingsPage("nope", "memory.rules", false)).toBe("memory.rules");
    expect(resolveSettingsPage("last", "island", false)).toBe("general.island");
  });

  it("原生事件也能驱动搜索框（不依赖 user-event）", () => {
    render(<SettingsPage />);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索设置" }), {
      target: { value: "SSH" },
    });
    expect(screen.getByRole("list", { name: "搜索结果" })).toBeTruthy();
  });
});
