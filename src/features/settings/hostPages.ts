/**
 * 本系统上做不了、不显示的设置页和设置小节。
 *
 * - 整页：`navigation.ts` 算可见页时查 `hostHasPage`，所以导航、设置内搜索、深链落点都跟着走，
 *   指向这类页的深链落到同组第一页。
 * - 页里的一块：按它在 `navigation.ts` 登记的搜索词条认（`hostHasEntry`）。画这一块的页查它
 *   决定画不画，`settingsSearch.ts` 查它，免得搜到一条跳过去却找不到的结果。
 *
 * Linux 图形版：
 * - `advanced.sandboxNetwork`（Windows 沙盒联网）：只有 Windows 有这个组件，别的系统上这一页是空的。
 * - 「岛里可用的浏览器」（`island.browser.*`）：选「只用我的浏览器」后 Agent 只能读系统浏览器，
 *   而读系统浏览器只有 Windows 实现，Linux 上选了岛里就没有浏览器可用。外置 Chrome 接好后再放出来。
 * - 「开机启动」（`system.autostart.title`）：宿主只在 Windows 上实现（`src-tauri/src/autostart/mod.rs`），
 *   别的系统报 `supported=false`，`AutostartRow` 不画这一行；这里让设置内搜索在 Linux 上也搜不到它。
 *   macOS 同样不画这一行，但搜索词条照旧（不在 Linux 分支里动别的系统）。
 * - `browser.clear`（清除浏览数据）不在此列：宿主在 Linux 上清内嵌网页标签（WebKitGTK）和专用 Chrome
 *   两份（`src-tauri/src/commands/browser_data_clear.rs`），这一页照常显示。
 *
 * 反过来，只有 Linux 才有的页（`LINUX_ONLY_PAGES`）在别的系统上不显示：
 * - `advanced.sandboxStatus`（沙箱状态）：宿主只在 Linux 上探测沙箱启动器，别的系统没有可显示的内容。
 *
 * 不开放插件的系统（`platform/hostPlugins.ts`）：只和插件有关的页（`PLUGIN_PAGES`）和别的页里
 * 只和插件有关的小节（`PLUGIN_ENTRIES`）不显示。
 */
import { isLinuxHost } from "../../platform/hostPlatform";
import { hostHasPlugins } from "../../platform/hostPlugins";

const LINUX_UNAVAILABLE_PAGES: readonly string[] = ["advanced.sandboxNetwork"];
const LINUX_ONLY_PAGES: readonly string[] = ["advanced.sandboxStatus"];

/** 「岛里可用的浏览器」这一块的小节标题，画这一块的页用它问 `hostHasEntry`。 */
export const ISLAND_BROWSER_ENTRY = "island.browser.section";
/** 通用 › 窗口与启动 里的「开机启动」一行（`AutostartRow`）。 */
export const AUTOSTART_ENTRY = "system.autostart.title";
const LINUX_UNAVAILABLE_ENTRIES: readonly string[] = [
  ISLAND_BROWSER_ENTRY,
  "island.browser.title",
  AUTOSTART_ENTRY,
];

/** 只和插件有关的页：系统 › 插件、高级 › 插件开发（含全局服务、WebAny 开发开关）。 */
const PLUGIN_PAGES: readonly string[] = ["system.plugins", "advanced.pluginDev"];

/** 数据与存储 › 位置 里的「插件数据位置」，画这一块的页用它问 `hostHasEntry`。 */
export const PLUGIN_DATA_LOCATION_ENTRY = "kb:plugins.storage.locationTitle";
/** 数据与存储 › 自动清理 里的「插件存储配额」，画这一块的页用它问 `hostHasEntry`。 */
export const PLUGIN_BLOB_QUOTA_ENTRY = "kb:plugins.storage.quotaTitle";
/** 通用 › 对话 › 新对话示例卡 里的「显示插件提供的卡片」（连同下面逐个插件的开关）。 */
export const EXAMPLE_PLUGIN_CARDS_ENTRY = "general.chat.examples.plugins.title";
const PLUGIN_ENTRIES: readonly string[] = [
  PLUGIN_DATA_LOCATION_ENTRY,
  PLUGIN_BLOB_QUOTA_ENTRY,
  EXAMPLE_PLUGIN_CARDS_ENTRY,
];

/** 本系统有没有这一页；`linux` 不传按本机判定，`plugins` 不传按 `linux` 判定。 */
export function hostHasPage(
  pageId: string,
  linux: boolean = isLinuxHost(),
  plugins: boolean = hostHasPlugins(linux),
): boolean {
  if (!plugins && PLUGIN_PAGES.includes(pageId)) return false;
  if (!linux && LINUX_ONLY_PAGES.includes(pageId)) return false;
  return !(linux && LINUX_UNAVAILABLE_PAGES.includes(pageId));
}

/** 本系统有没有这条搜索词条对应的小节 / 行；`linux` 不传按本机判定，`plugins` 不传按 `linux` 判定。 */
export function hostHasEntry(
  searchKey: string,
  linux: boolean = isLinuxHost(),
  plugins: boolean = hostHasPlugins(linux),
): boolean {
  if (!plugins && PLUGIN_ENTRIES.includes(searchKey)) return false;
  return !(linux && LINUX_UNAVAILABLE_ENTRIES.includes(searchKey));
}
