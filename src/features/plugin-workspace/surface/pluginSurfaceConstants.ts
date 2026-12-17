/**
 * 插件 UI 出现在哪儿。与位置无关的宿主 `PluginSurfaceHost` 只用它选 sandbox 预设、
 * 崩溃处理方式、交给 method router 做裁决依据；布局、标题栏、关闭等位置专属行为由调用方负责。
 *
 * `profile`（个人信息条）在 0.4.5 不嵌 iframe（方案 §3.3），保留这个值是为了让
 * `profile.set_status` 等请求能用同一套类型描述位置。`topbar` 是既有的顶栏常驻 surface。
 * 与 `generated/commands.ts` 的 `PluginSurfaceKind`（manifest `opens.kind`）不是一回事。
 */
export const PLUGIN_SURFACE_KIND = {
  WORKSPACE: "workspace",
  WINDOW: "window",
  PAGE: "page",
  PROFILE: "profile",
  EDITOR: "editor",
  TOPBAR: "topbar",
  /** 0.4.6 示例卡「查看」浮层：主窗口里卡片上方的临时页面，白名单见 starterViewBridgeHandler。 */
  STARTER_VIEW: "starter_view",
} as const;

export type PluginSurfaceHostKind = (typeof PLUGIN_SURFACE_KIND)[keyof typeof PLUGIN_SURFACE_KIND];

/**
 * iframe sandbox 预设。全部不给 allow-same-origin / allow-modals / allow-popups /
 * allow-top-navigation：插件页面保持 opaque origin，拿不到宿主 IPC。
 * allow-downloads：插件导出结果（如生成的音频）走浏览器下载，由用户在系统对话框里选位置。
 * 顶栏只是一条状态，不需要下载；示例卡查看浮层只做展示，同样不给下载。
 */
const SANDBOX_WITH_DOWNLOADS = "allow-scripts allow-downloads";
const SANDBOX_SCRIPTS_ONLY = "allow-scripts";

export const PLUGIN_SURFACE_SANDBOX: Readonly<Record<PluginSurfaceHostKind, string>> = {
  [PLUGIN_SURFACE_KIND.WORKSPACE]: SANDBOX_WITH_DOWNLOADS,
  [PLUGIN_SURFACE_KIND.WINDOW]: SANDBOX_WITH_DOWNLOADS,
  [PLUGIN_SURFACE_KIND.PAGE]: SANDBOX_WITH_DOWNLOADS,
  [PLUGIN_SURFACE_KIND.EDITOR]: SANDBOX_WITH_DOWNLOADS,
  [PLUGIN_SURFACE_KIND.PROFILE]: SANDBOX_SCRIPTS_ONLY,
  [PLUGIN_SURFACE_KIND.TOPBAR]: SANDBOX_SCRIPTS_ONLY,
  [PLUGIN_SURFACE_KIND.STARTER_VIEW]: SANDBOX_SCRIPTS_ONLY,
};

/**
 * iframe `allow`（Permissions Policy）预设：交互式 surface 只委托 clipboard-write，
 * 让插件的「复制结果」按钮能直接调 `navigator.clipboard.writeText`。
 * 写剪贴板要用户手势触发，且只能写不能读，风险可控；读剪贴板能拿到用户在别处复制的内容，
 * 更敏感，不委托（需要读就走 Bridge 由宿主裁决）。顶栏与个人信息条只是状态展示，不委托任何能力。
 * 不要往这里加 clipboard-read 或其他 feature。
 */
const ALLOW_CLIPBOARD_WRITE = "clipboard-write";

export const PLUGIN_SURFACE_ALLOW: Readonly<Record<PluginSurfaceHostKind, string | undefined>> = {
  [PLUGIN_SURFACE_KIND.WORKSPACE]: ALLOW_CLIPBOARD_WRITE,
  [PLUGIN_SURFACE_KIND.WINDOW]: ALLOW_CLIPBOARD_WRITE,
  [PLUGIN_SURFACE_KIND.PAGE]: ALLOW_CLIPBOARD_WRITE,
  [PLUGIN_SURFACE_KIND.EDITOR]: ALLOW_CLIPBOARD_WRITE,
  [PLUGIN_SURFACE_KIND.PROFILE]: undefined,
  [PLUGIN_SURFACE_KIND.TOPBAR]: undefined,
  /** 查看浮层里的「复制正文」之类按钮要写剪贴板。 */
  [PLUGIN_SURFACE_KIND.STARTER_VIEW]: ALLOW_CLIPBOARD_WRITE,
};

/** 插件经 `ui.report_crash` 报告崩溃（或 iframe 加载出错）后宿主怎么做。 */
export const PLUGIN_SURFACE_CRASH_MODE = {
  /** 只记录日志、通知调用方，iframe 保留（侧栏面板与顶栏的既有行为）。 */
  LOG: "log",
  /** 拆掉 iframe、显示崩溃占位，不自动重载（方案 §8，窗口 / 整页 / 编辑器）。 */
  PLACEHOLDER: "placeholder",
} as const;

export type PluginSurfaceCrashMode =
  (typeof PLUGIN_SURFACE_CRASH_MODE)[keyof typeof PLUGIN_SURFACE_CRASH_MODE];

export const PLUGIN_SURFACE_DEFAULT_CRASH_MODE: Readonly<
  Record<PluginSurfaceHostKind, PluginSurfaceCrashMode>
> = {
  [PLUGIN_SURFACE_KIND.WORKSPACE]: PLUGIN_SURFACE_CRASH_MODE.LOG,
  [PLUGIN_SURFACE_KIND.TOPBAR]: PLUGIN_SURFACE_CRASH_MODE.LOG,
  [PLUGIN_SURFACE_KIND.PROFILE]: PLUGIN_SURFACE_CRASH_MODE.LOG,
  [PLUGIN_SURFACE_KIND.WINDOW]: PLUGIN_SURFACE_CRASH_MODE.PLACEHOLDER,
  [PLUGIN_SURFACE_KIND.PAGE]: PLUGIN_SURFACE_CRASH_MODE.PLACEHOLDER,
  [PLUGIN_SURFACE_KIND.EDITOR]: PLUGIN_SURFACE_CRASH_MODE.PLACEHOLDER,
  [PLUGIN_SURFACE_KIND.STARTER_VIEW]: PLUGIN_SURFACE_CRASH_MODE.PLACEHOLDER,
};

/** `host.theme_changed` / `bridge.ready` 的主题取值；与 SDK `PluginWorkspaceContext.theme` 一致。 */
export const PLUGIN_SURFACE_THEME = {
  LIGHT: "light",
  DARK: "dark",
} as const;

export type PluginSurfaceTheme = (typeof PLUGIN_SURFACE_THEME)[keyof typeof PLUGIN_SURFACE_THEME];

export function pluginSurfaceTheme(isDark: boolean): PluginSurfaceTheme {
  return isDark ? PLUGIN_SURFACE_THEME.DARK : PLUGIN_SURFACE_THEME.LIGHT;
}
