import type { ComponentType, ReactNode } from "react";
import {
  Bot,
  Brain,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  Monitor,
  Plug,
  SlidersHorizontal,
  Wrench,
} from "../../shared/ui/icons";
import { ConnectHubPage } from "../connect-hub/ConnectHubPage";
import { AboutTab } from "./tabs/about/AboutTab";
import { ForgeAccountsPage, IssueIntakePage, IssueSyncPage } from "./tabs/access/AccessTab";
import {
  AgentRuntimePage,
  AgentSafetyPage,
  AgentSandboxPage,
  AgentWebPage,
  SandboxNetworkPage,
  SandboxStatusPage,
} from "./tabs/agent/AgentTab";
import {
  BrowserAgentPage,
  BrowserClearPage,
  BrowserIdentityPage,
  BrowserSearchPage,
} from "./tabs/browser/BrowserTab";
import { DiagnosticsPage } from "./tabs/diagnostics/DiagnosticsTab";
import { ExtSourcesPage } from "./tabs/ext-sources/ExtSourcesPage";
import { GeneralAppearancePage } from "./tabs/general/GeneralTab";
import { GeneralChatPage } from "./tabs/general/GeneralChatPage";
import { IslandTab } from "./tabs/island/IslandTab";
import {
  MemoryPage,
  ProjectRulesPage,
  PromptOverridePage,
} from "./tabs/memory-prompts/MemoryPromptsTab";
import { ModelTab } from "./tabs/model/ModelTab";
import { NotifySettingsPage } from "./tabs/notify/NotifySettingsPage";
import { OpenWithTab } from "./tabs/open-with/OpenWithTab";
import { PluginDevPage, PluginsPage } from "./tabs/plugins/PluginsTab";
import { ArchivedThreadsTab } from "./tabs/projects/ArchivedThreadsTab";
import { ProjectsTab } from "./tabs/projects/ProjectsTab";
import { RemoteTab } from "./tabs/remote/RemoteTab";
import { SecretEnvTab } from "./tabs/secret-env/SecretEnvTab";
import {
  DataExportPage,
  StorageCleanupPage,
  StorageDangerPage,
  StorageLocationPage,
  StorageUsagePage,
} from "./tabs/storage/StorageTab";
import { SystemTerminalPage, SystemWindowPage } from "./tabs/system/SystemTab";
import { ThemeTab } from "./tabs/theme/ThemeTab";
import type { SettingsGroupId, SettingsPageId } from "./navigation";

/**
 * 二级页 → 面板组件。导航树（`navigation.ts`）新增页时这里会因类型不全先报错，
 * 保证导航、搜索与实际面板三者同步。
 */
export const SETTINGS_PAGE_PANELS: Record<SettingsPageId, ComponentType> = {
  "general.appearance": GeneralAppearancePage,
  "general.theme": ThemeTab,
  "general.chat": GeneralChatPage,
  "general.island": IslandTab,
  "general.window": SystemWindowPage,
  "general.notify": NotifySettingsPage,
  "projects.list": ProjectsTab,
  "projects.archivedThreads": ArchivedThreadsTab,
  "agent.model": ModelTab,
  "agent.safety": AgentSafetyPage,
  "agent.web": AgentWebPage,
  "agent.runtime": AgentRuntimePage,
  "agent.sandbox": AgentSandboxPage,
  "memory.memory": MemoryPage,
  "memory.prompts": PromptOverridePage,
  "memory.rules": ProjectRulesPage,
  "browser.search": BrowserSearchPage,
  "browser.identity": BrowserIdentityPage,
  "browser.agent": BrowserAgentPage,
  "browser.clear": BrowserClearPage,
  "connect.overview": ConnectHubPage,
  "connect.forge": ForgeAccountsPage,
  "connect.extSources": ExtSourcesPage,
  "connect.secretEnv": SecretEnvTab,
  "connect.ssh": RemoteTab,
  "connect.intake": IssueIntakePage,
  "connect.sync": IssueSyncPage,
  "data.usage": StorageUsagePage,
  "data.location": StorageLocationPage,
  "data.cleanup": StorageCleanupPage,
  "data.export": DataExportPage,
  "data.danger": StorageDangerPage,
  "system.terminal": SystemTerminalPage,
  "system.openWith": OpenWithTab,
  "system.plugins": PluginsPage,
  "advanced.diagnostics": DiagnosticsPage,
  "advanced.sandboxNetwork": SandboxNetworkPage,
  "advanced.sandboxStatus": SandboxStatusPage,
  "advanced.pluginDev": PluginDevPage,
  about: AboutTab,
};

export const SETTINGS_GROUP_ICONS: Record<SettingsGroupId, ReactNode> = {
  general: <SlidersHorizontal size={16} />,
  projects: <FolderOpen size={16} />,
  agent: <Bot size={16} />,
  memory: <Brain size={16} />,
  browser: <Globe size={16} />,
  connect: <Plug size={16} />,
  data: <HardDrive size={16} />,
  system: <Monitor size={16} />,
  advanced: <Wrench size={16} />,
  about: <Info size={16} />,
};
