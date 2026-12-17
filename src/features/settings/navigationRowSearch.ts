/**
 * 行数较多的几页搜索词条，由 `navigation.ts` 的 `SETTINGS_GROUPS` 引用。
 *
 * 写法见 `navigation.ts` 顶部 `search` 的说明：只登记小节 / 行标题，不在 settings 命名空间的写
 * `ns:key`；顺序就是页面上从上到下的顺序。这里只管登记，不 import `navigation.ts`。
 */

/** 通用 › 窗口与启动（0.4.6 起从 `navigation.ts` 挪到这里，给「通知」一页腾行数）。 */
export const WINDOW_PAGE_SEARCH = [
  "system.window.title",
  "system.autostart.title",
  "system.closeBehavior.title",
  "general.hideShortcut.title",
] as const;

/** 通用 › 通知（0.4.6 系统通知方案第 5、6 节）：总开关、主题、内容、免打扰、系统通知设置。 */
export const NOTIFY_PAGE_SEARCH = [
  "osNotify.enabled.title",
  "osNotify.topics.title",
  "osNotify.overdueDigest.title",
  "osNotify.content.title",
  "osNotify.preview.title",
  "osNotify.sound.title",
  "osNotify.dnd.title",
  "osNotify.dnd.pause.title",
  "osNotify.osSettings.title",
] as const;

/** 模型与 Agent › 模型：角色小节，之后是各角色行（顺序同宿主下发的角色顺序）。 */
export const MODEL_PAGE_SEARCH = [
  "model.roles.title",
  "model.role.agent.title",
  "model.role.planner.title",
  "model.role.critic.title",
  "model.role.subagent_fast.title",
  "model.role.subagent.title",
  "model.role.subagent_deep.title",
  "model.role.vision.title",
  "model.fallbackChain.title",
  "model.promptCacheTtl.sectionTitle",
] as const;

/**
 * 模型与 Agent › 子代理工作区（0.4.6 前叫「子代理沙箱」，小节名没改，搜「沙箱」仍能找到）。
 * 页标题同名的那条会被过滤，所以行标题必须登记。
 */
export const AGENT_SANDBOX_SEARCH = [
  "agent.subagentSandbox.title",
  "agent.subagentSandbox.idleDays",
  "agent.subagentSandbox.repoCap",
  "agent.shadowExcludes.title",
] as const;

/** 数据与存储 › 空间与清理。 */
export const DATA_CLEANUP_SEARCH = [
  "storage.aiRuntimeBudget.title",
  "storage.retention.title",
  "storage.cleanup.title",
] as const;

/**
 * 系统 › 打开方式：外部打开方式，之后是 HTML 预览三行，最后是文件树（自动同步外部文件改动，
 * 「文件同步」是它的搜索别名，行上挂了 `settingsSearchTarget`）。
 */
export const OPEN_WITH_SEARCH = [
  "openWith.title",
  "htmlPreview.title",
  "htmlPreview.runScripts",
  "htmlPreview.network",
  "general.fsWatch.sectionTitle",
  "general.fsWatch.title",
  "general.fsWatch.searchAlias",
] as const;

/**
 * 系统与插件 › 插件：安装、导航入口、插件窗口、数据占用，最后是「存储」区块（数据位置与文件上限，
 * 0.4.6 前在「数据与存储」两页）。「插件文件上限」不再单独成节，两行上限挂了 `settingsSearchTarget`。
 */
export const PLUGINS_PAGE_SEARCH = [
  "kb:plugins.settings.installTitle",
  "kb:plugins.creator.allowUnsigned",
  "shell:pluginNav.settingsTitle",
  "workspace:pluginWindow.listTitle",
  "kb:plugins.storage.title",
  "kb:plugins.storage.sectionTitle",
  "kb:plugins.storage.locationTitle",
  "kb:plugins.storage.quotaTitle",
  "kb:plugins.storage.blobItemLimit",
  "kb:plugins.storage.blobTotalLimit",
] as const;

/**
 * 高级与诊断 › 诊断。「打包日志」按钮在「上次退出」那一行里；「导出对话数据」0.4.6 前在
 * 「数据与存储 › 导出与找回」。
 */
export const DIAGNOSTICS_SEARCH = [
  "diagnostics:lastExit.title",
  "diagnostics:logBundle.action",
  "files.capture.title",
  "files.export.title",
  "kb:channel.access.diagnostics",
  "issueIntake.lastReport.title",
  "browser.agent.backend.label",
  "browser.agent.sessions.label",
] as const;
