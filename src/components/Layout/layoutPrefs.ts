/**
 * 主布局的持久化偏好键与一级页面枚举（单一来源）。
 *
 * 折叠态 / 各栏宽度的键集中在 `projectFiles/constants.ts` 与 `editor/constants.ts`；
 * 本模块只负责"左侧栏展开态 + 当前一级页面"这两项布局记忆，避免散落字符串。
 */
import { BUILD_CAPS } from "../../platform/buildFlavor";

/** UI 偏好键：左侧栏是否展开（"1" 展开 / "0" 收起）。 */
export const PREF_KEY_SIDEBAR_OPEN = "layout.sidebarOpen";

/** UI 偏好键：当前激活的一级页面（取值见 {@link SIDEBAR_TABS}）。 */
export const PREF_KEY_ACTIVE_PAGE = "layout.activePage";

/**
 * 对话工作区三栏的「隐藏」态偏好键（"1" 隐藏 / 缺省或 "0" 显示）。
 *
 * 与 `projectFiles.collapsed` / `editor.collapsed`（收起为窄条）相互独立：
 * 这里是**完全隐藏**该栏、由其余可见栏填满，仅影响渲染与宽度分配，不销毁
 * 对话 / 编辑器标签等内容状态（仍缓存在各自 store 中，重新显示即恢复）。
 */
export const PREF_KEY_FILE_PANEL_HIDDEN = "layout.filePanelHidden";
export const PREF_KEY_CONVERSATION_HIDDEN = "layout.conversationHidden";
export const PREF_KEY_EDITOR_PANEL_HIDDEN = "layout.editorPanelHidden";
export const PREF_KEY_TERMINAL_PANEL_HIDDEN = "layout.terminalPanelHidden";

/**
 * UI 偏好键：对话工作区三栏（文件区 / 对话区 / 编辑器）的自定义排布。
 *
 * 值为带版本号的 JSON（`{ version, root }`，见 `workspaceLayoutPrefs.ts`），存的是一棵
 * 可嵌套的布局树：三栏既能左右排也能上下叠。全局存储，不按项目或对话隔离；解析对
 * 任何非法 / 缺省输入都回退默认布局，并补齐缺失的栏，保证渲染层永远拿到含全部三类
 * pane、无重复的合法结构。
 */
export const PREF_KEY_CHAT_WORKSPACE_LAYOUT = "layout.chatWorkspace.tree";
/**
 * 用户手动保存的多套自定义布局（`{ version, profiles }`，见 `workspaceLayoutProfiles.ts`）。
 * 官方预设由代码定义，不写入此键。
 */
export const PREF_KEY_CHAT_WORKSPACE_PROFILES = "layout.chatWorkspace.profiles";
/**
 * 旧版单条自定义布局快照；首次读多套列表时迁移一次，之后不再写入。
 */
export const PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT = "layout.chatWorkspace.custom";

/**
 * 旧版 UI 偏好键：三栏的从左到右顺序（`{ version, order }`）。
 *
 * 已被 {@link PREF_KEY_CHAT_WORKSPACE_LAYOUT} 取代，仅在首次升级时读一次用于迁移
 * （连同旧的逐栏像素宽一起换算成布局树的比例），之后不再写入。
 */
export const PREF_KEY_CHAT_WORKSPACE_ORDER = "layout.chatWorkspace.order";

/**
 * UI 偏好键：最新发送气泡在对话结束后是否仍保持吸顶悬浮。
 *
 * 缺省视为开启（"1"），以保留既有交互；设置页关闭后写入 "0"。
 */
export const PREF_KEY_CHAT_PIN_SENT_AFTER_DONE = "chat.pinSentAfterDone";

/**
 * UI 偏好键：每一轮的「执行过程」折叠是否默认展开（含历史轮）。
 *
 * 缺省视为关闭（只有 "1" 算开），保持默认折叠；终端版的工具组折叠读同一个键。
 */
export const PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS = "chat.expandProcessFolds";

/**
 * UI 偏好键：模型选择器第一列（厂商）怎么展开（Q-283）。值 `hover` / `click`，
 * 缺省与认不出的值都按 `hover`；面板顶栏的切换按钮写入。
 */
export const PREF_KEY_CHAT_MODEL_PICKER_EXPAND = "chat.modelPickerExpand";
export type ModelPickerExpand = "hover" | "click";
export const parseModelPickerExpand = (raw: string | undefined): ModelPickerExpand =>
  raw === "click" ? "click" : "hover";

/** 左侧栏一级页面标识全集（顺序与导航一致）。 */
export const SIDEBAR_TABS = [
  "chat",
  "kb",
  "skills",
  "task",
  // 待办任务（Issue）：要我处理的 / 我派出去的 / 已完成。
  "issues",
  "team",
  // CI/CD 不再是一级页面：入口改为聊天侧栏「全局」上方的 CI/CD 对话抽屉与状态栏弹层；
  // 偏好里残留的 "cicd" 经 isSidebarTab 校验后回退到默认页。
  // OA / IM 远端控制是主业务页面，不再藏在设置里。
  "remote-control",
  // 插件整页（任务三十九 39-2）：具体是哪个插件页由 features/plugin-pages 记录。
  "plugin-page",
  "settings",
  "help",
] as const;

export type SidebarTab = (typeof SIDEBAR_TABS)[number];

/**
 * 校验任意值是否为合法一级页面标识；偏好里残留的非法值回退到默认页。
 * 关掉能力位的页面也算非法（Me 隐藏了「Agent 团队」，偏好里存过 team 时回到默认页）。
 */
export function isSidebarTab(value: string | undefined): value is SidebarTab {
  if (value === "team" && !BUILD_CAPS.AGENT_TEAM) return false;
  return value !== undefined && (SIDEBAR_TABS as readonly string[]).includes(value);
}
