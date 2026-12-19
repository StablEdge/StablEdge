import { isMacOS } from "../../platform/os";

/**
 * 设置页导航的单一真源：分组、二级页、顺序、搜索词条、旧 tab key 都在这里登记。
 *
 * 两级结构：分组下是二级页，左栏全部展开、分组名只做小标题；只有一页的分组（关于）整行是入口。
 * 设置页内搜索和顶部全局搜索都从这棵树派生索引，导航改了索引自动跟着变。
 *
 * - `search`：页上能搜到的词条（i18n 键；不在 settings 命名空间的写 `ns:key`）。只登记
 *   小节 / 行标题，按钮、占位符、报错这类文案命中了也没有可去的位置。
 * - `legacy`：改版前的一级 tab key，旧深链按它落页；旧页签名 `nav.<key>` 兼作搜索别名（搜「岛」仍能找到）。
 * - `teamOnly`：只对团队有意义的页，`isTeamOnlyHidden()` 打开时整页隐藏。
 * - `danger`：导航上带红点的页（不可恢复的操作）。
 * - `windowsOnly`：只在 Windows 有意义的页（如 PowerShell / CMD 默认终端），macOS 上整页隐藏
 *   （mac 分支，保护清单 §36）。
 */
import { AGENT_SAFETY_SEARCH } from "./navigationAgentSafetySearch";
import { GENERAL_CHAT_SEARCH } from "./navigationChatSearch";
import { CONNECT_SETTINGS_PAGES } from "./navigationConnectPages";
import { PROJECTS_SETTINGS_PAGES } from "./navigationProjectsPages";
import {
  AGENT_SANDBOX_SEARCH,
  DATA_CLEANUP_SEARCH,
  DIAGNOSTICS_SEARCH,
  MODEL_PAGE_SEARCH,
  NOTIFY_PAGE_SEARCH,
  OPEN_WITH_SEARCH,
  PLUGINS_PAGE_SEARCH,
  WINDOW_PAGE_SEARCH,
} from "./navigationRowSearch";
import { THEME_PAGE_SEARCH } from "./tabs/theme/themeSearch";

interface SettingsPageDef {
  readonly id: string;
  readonly search: readonly string[];
  readonly legacy?: readonly string[];
  readonly teamOnly?: boolean;
  readonly danger?: boolean;
  readonly windowsOnly?: boolean;
}

interface SettingsGroupDef {
  readonly id: string;
  /** 在这一组前画分隔线（把「高级与诊断」与日常设置隔开）。 */
  readonly separatorBefore?: boolean;
  readonly pages: readonly SettingsPageDef[];
}

export const SETTINGS_GROUPS = [
  {
    id: "general",
    pages: [
      {
        id: "general.appearance",
        legacy: ["general"],
        search: [
          "general.language.title",
          "general.theme.title",
          "general.lowGraphics.title",
          "general.motion.title",
          "general.backdrop.title",
          "general.font.sizeLabel",
          "general.font.familyLabel",
        ],
      },
      { id: "general.theme", search: THEME_PAGE_SEARCH },
      { id: "general.chat", search: GENERAL_CHAT_SEARCH },
      {
        id: "general.island",
        legacy: ["island"],
        search: [
          "island.workspace.section",
          "island.workspace.title",
          "island.orb.section",
          "island.size.title",
          "island.autoCollapse.title",
        ],
      },
      { id: "general.window", search: WINDOW_PAGE_SEARCH },
      { id: "general.notify", search: NOTIFY_PAGE_SEARCH },
    ],
  },
  { id: "projects", pages: PROJECTS_SETTINGS_PAGES },
  {
    id: "agent",
    pages: [
      { id: "agent.model", legacy: ["model"], search: MODEL_PAGE_SEARCH },
      { id: "agent.safety", legacy: ["agent"], search: AGENT_SAFETY_SEARCH },
      { id: "agent.web", search: ["agent.webResearch.title", "agent.webResearch.engine.title"] },
      {
        id: "agent.runtime",
        search: [
          "agent.harness.title",
          "agent.granularTodos.title",
          "agent.maxIterations.title",
          "agent.subagentConcurrency.title",
        ],
      },
      { id: "agent.sandbox", search: AGENT_SANDBOX_SEARCH },
    ],
  },
  {
    id: "memory",
    pages: [
      { id: "memory.memory", legacy: ["memoryPrompts"], search: [] },
      {
        id: "memory.prompts",
        search: ["memoryPrompts.prompts.title", "memoryPrompts.prompts.preview.title"],
      },
      { id: "memory.rules", search: [] },
    ],
  },
  {
    id: "browser",
    pages: [
      {
        id: "browser.search",
        legacy: ["browser"],
        search: ["browser.searchEngine.title", "browser.frequentSites.title"],
      },
      { id: "browser.identity", search: ["browser.vault.title", "browser.identities.title"] },
      {
        id: "browser.agent",
        search: [
          "browser.agent.title",
          "browser.agent.loginMode.title",
          "browser.agent.accounts.title",
          "island.browser.section",
          "island.browser.title",
        ],
      },
      { id: "browser.clear", search: ["browser.clearData.title"] },
    ],
  },
  // 这一组的二级页登记在 `navigationConnectPages.ts`。
  { id: "connect", pages: CONNECT_SETTINGS_PAGES },
  {
    id: "data",
    pages: [
      { id: "data.usage", legacy: ["storage"], search: ["storage.overview.title"] },
      { id: "data.location", search: ["shell:globalFolder.settingsTitle", "storage.kb.title"] },
      { id: "data.cleanup", search: DATA_CLEANUP_SEARCH },
      {
        id: "data.export",
        legacy: ["dataRecovery", "files"],
        search: ["dataRecovery.title", "dataRecovery.scan.title"],
      },
      { id: "data.danger", danger: true, search: ["storage.reset.title"] },
    ],
  },
  {
    id: "system",
    pages: [
      // windowsOnly：mac 分支（保护清单 §36），macOS 终端固定 zsh / Bash，这页整页隐藏。
      { id: "system.terminal", legacy: ["system"], search: [], windowsOnly: true },
      { id: "system.openWith", legacy: ["openWith"], search: OPEN_WITH_SEARCH },
      { id: "system.plugins", legacy: ["plugins"], search: PLUGINS_PAGE_SEARCH },
    ],
  },
  {
    id: "advanced",
    separatorBefore: true,
    pages: [
      { id: "advanced.diagnostics", search: DIAGNOSTICS_SEARCH },
      // windowsOnly：mac 分支（12-04 顺修），网络隔离组件只在 Windows 上有；macOS 的 Skill 脚本沙箱
      // 走 Seatbelt、自带代理放行，这页在 mac 上只剩一行「当前系统不支持」，整页隐藏。
      { id: "advanced.sandboxNetwork", search: ["agent.sandboxNetwork.title"], windowsOnly: true },
      {
        id: "advanced.pluginDev",
        search: [
          "kb:plugins.creator.studioTitle",
          "workspace:pluginWorkers.title",
          "kb:plugins.settings.webAny",
        ],
      },
    ],
  },
  {
    id: "about",
    pages: [
      { id: "about", legacy: ["about"], search: ["about.currentVersion", "about.checkUpdate"] },
    ],
  },
] as const satisfies readonly SettingsGroupDef[];

type SettingsGroupEntry = (typeof SETTINGS_GROUPS)[number];
export type SettingsGroupId = SettingsGroupEntry["id"];
export type SettingsPageId = SettingsGroupEntry["pages"][number]["id"];

/** 运行期统一按宽类型读，免得每处都和 `as const` 的字面量联合较劲。 */
export interface SettingsPageInfo {
  readonly id: SettingsPageId;
  readonly group: SettingsGroupId;
  readonly search: readonly string[];
  readonly legacy: readonly string[];
  readonly teamOnly: boolean;
  readonly danger: boolean;
  readonly windowsOnly?: boolean;
}

export interface SettingsGroupInfo {
  readonly id: SettingsGroupId;
  readonly separatorBefore: boolean;
  readonly pages: readonly SettingsPageInfo[];
}

const GROUP_INFOS: readonly SettingsGroupInfo[] = SETTINGS_GROUPS.map(
  (group: SettingsGroupDef) => ({
    id: group.id as SettingsGroupId,
    separatorBefore: group.separatorBefore ?? false,
    pages: group.pages.map((page) => ({
      id: page.id as SettingsPageId,
      group: group.id as SettingsGroupId,
      search: page.search,
      legacy: page.legacy ?? [],
      teamOnly: page.teamOnly ?? false,
      danger: page.danger ?? false,
      windowsOnly: page.windowsOnly ?? false,
    })),
  }),
);

const PAGE_INFOS: readonly SettingsPageInfo[] = GROUP_INFOS.flatMap((group) => group.pages);

export const SETTINGS_PAGE_IDS: readonly SettingsPageId[] = PAGE_INFOS.map((page) => page.id);

/** 改版前的一级 tab key（含更早的 `remoteControl`）。 */
export type LegacySettingsTab =
  | "general"
  | "island"
  | "model"
  | "agent"
  | "secretEnv"
  | "memoryPrompts"
  | "plugins"
  | "storage"
  | "dataRecovery"
  | "files"
  | "openWith"
  | "browser"
  | "remote"
  | "access"
  | "remoteControl"
  | "system"
  | "about";

/** 「回到上次停留的页」：标题栏「设置」按钮用它，没有记录时落到第一页。 */
export const SETTINGS_LAST_PAGE = "last";

/**
 * 深链能携带的目标：二级页 id、旧 tab key，或「上次停留的页」。
 * 外部入口可以继续写旧 key，设置页按 `resolveSettingsPage` 收敛。
 */
export type SettingsTab = SettingsPageId | LegacySettingsTab | typeof SETTINGS_LAST_PAGE;

export const DEFAULT_SETTINGS_TAB: SettingsTab = SETTINGS_LAST_PAGE;

export const FIRST_SETTINGS_PAGE: SettingsPageId = "general.appearance";

/** 上次停留的二级页（ui_pref，按账号存）。 */
export const PREF_KEY_SETTINGS_LAST_PAGE = "settings.lastPage";

const LEGACY_TO_PAGE: ReadonlyMap<string, SettingsPageId> = new Map(
  PAGE_INFOS.flatMap((page) => page.legacy.map((key) => [key, page.id] as const)),
);

export function isSettingsPageId(value: unknown): value is SettingsPageId {
  return typeof value === "string" && SETTINGS_PAGE_IDS.includes(value as SettingsPageId);
}

/** 旧 tab key → 新二级页；不认识的返回 undefined。 */
export function legacySettingsPage(value: string): SettingsPageId | undefined {
  return LEGACY_TO_PAGE.get(value);
}

/**
 * 外部深链传入的字符串收敛成合法目标：二级页 id 原样，旧 tab key 换成对应二级页，
 * 其余（含空值、拼错的 key）回到「上次停留的页」。
 */
export function resolveSettingsTab(value: string | null | undefined): SettingsTab {
  if (!value) return DEFAULT_SETTINGS_TAB;
  if (isSettingsPageId(value)) return value;
  return legacySettingsPage(value) ?? DEFAULT_SETTINGS_TAB;
}

export function settingsPageInfo(id: SettingsPageId): SettingsPageInfo {
  const info = PAGE_INFOS.find((page) => page.id === id);
  if (!info) throw new Error(`unknown settings page: ${id}`);
  return info;
}

/** 可见的分组：隐藏团队页（与 macOS 上的 Windows 专属页）后变空的分组整组去掉。 */
export function visibleSettingsGroups(
  hideTeamOnly: boolean,
  macOS: boolean = isMacOS(),
): readonly SettingsGroupInfo[] {
  if (!hideTeamOnly && !macOS) return GROUP_INFOS;
  return GROUP_INFOS.map((group) => ({
    ...group,
    pages: group.pages.filter(
      (page) => !(hideTeamOnly && page.teamOnly) && !(macOS && page.windowsOnly),
    ),
  })).filter((group) => group.pages.length > 0);
}

export function visibleSettingsPages(
  hideTeamOnly: boolean,
  macOS: boolean = isMacOS(),
): readonly SettingsPageInfo[] {
  return visibleSettingsGroups(hideTeamOnly, macOS).flatMap((group) => group.pages);
}

/**
 * 把深链目标落到一张真实可见的页：「上次停留的页」读 `lastPage`，旧 key 换成新页。
 * 目标被隐藏（团队页）时落到同组第一页，不存在时回到第一页。
 */
export function resolveSettingsPage(
  target: string | null | undefined,
  lastPage: string | undefined,
  hideTeamOnly: boolean,
): SettingsPageId {
  const resolved = resolveSettingsTab(target);
  const candidate = resolved === SETTINGS_LAST_PAGE ? resolveSettingsTab(lastPage) : resolved;
  if (!isSettingsPageId(candidate)) return FIRST_SETTINGS_PAGE;
  const visible = visibleSettingsPages(hideTeamOnly);
  if (visible.some((page) => page.id === candidate)) return candidate;
  const group = settingsPageInfo(candidate).group;
  return visible.find((page) => page.group === group)?.id ?? FIRST_SETTINGS_PAGE;
}

/** 分组与页的显示名都在 settings 命名空间。 */
export function settingsGroupTitleKey(group: SettingsGroupId): string {
  return `nav.group.${group}`;
}

export function settingsPageTitleKey(page: SettingsPageId): string {
  return `nav.page.${page}`;
}
