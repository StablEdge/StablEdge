//! manifest v3 「出现位置」贡献：独立窗口、一级页面、个人信息条、编辑器。
//!
//! 所有带默认值的字段都会被序列化进签名字节（JCS），`scripts/plugin-manifest-contributions.mjs`
//! 必须以同一组默认值补齐；可选字段缺省时整字段不出现。

use serde::{Deserialize, Serialize};

/// 窗口外壳形态。新增外壳只需加一个变体，并在 [`PluginWindowChrome::is_frameless`]
/// 这一处决定它是否属于无框外壳（影响尺寸下限与透明许可）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq, Default)]
pub enum PluginWindowChrome {
    /// 应用统一自绘标题栏。
    #[default]
    #[serde(rename = "app")]
    App,
    /// 无框：除宿主关闭角标外全部像素交给插件。
    #[serde(rename = "none")]
    Frameless,
    /// 系统原生标题栏；标题由宿主强制加「插件名 · 」前缀，与透明互斥。
    #[serde(rename = "system")]
    System,
}

impl PluginWindowChrome {
    pub fn is_frameless(self) -> bool {
        matches!(self, Self::Frameless)
    }
}

/// 窗口初始位置。只接受预设，不接受绝对坐标（防伪造系统对话框）；
/// 将来「插件自定坐标」（`ui.window.position`）作为新变体加入。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowPosition {
    #[default]
    Cascade,
    Center,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// 布局切换时保持不动的点。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowAnchor {
    Center,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// 逻辑像素尺寸。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowLayout {
    pub id: String,
    pub size: PluginWindowSize,
    pub anchor: PluginWindowAnchor,
}

/// 网页窗口的内容种类（`contributions.windows[].content.kind`）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowWebKind {
    /// L2：只允许在 `allowed_origins` 白名单内导航的 https 网页。
    WebAllowlist,
    /// L3：任意公网 https 网页（敏感权限 `ui.window.web_any`；需开发者设置开启、用户激活）。
    WebAny,
}

/// 网页窗口内容：窗口不加载 workspace，而是在独立子 WebView 里打开 https 网页。
///
/// 用扁平结构而不是 internally tagged enum：`deny_unknown_fields` 对扁平结构行为确定；
/// 「哪种 kind 允许哪些字段」由安装校验负责。缺省字段不进签名字节。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowWebContent {
    pub kind: PluginWindowWebKind,
    /// 首次打开的 https 地址。
    pub url: String,
    /// `https://主机[:端口]` 形式的 origin 白名单（`web_allowlist` 必填，`web_any` 不得填写）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub allowed_origins: Vec<String>,
}

/// 窗口内容来源。缺省 `content` 时加载 `workspace` 的 entrypoint；声明了网页 `content`
/// 时 `workspace` 只作授权与生命周期锚点（权限记在它上面、随它停用 / 撤权关闭），页面不加载。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PluginWindowContent<'a> {
    Workspace {
        workspace_id: &'a str,
    },
    Web {
        anchor_workspace: &'a str,
        web: &'a PluginWindowWebContent,
    },
}

impl<'a> PluginWindowContent<'a> {
    /// 授权与生命周期挂靠的 workspace：普通窗口就是它加载的 workspace。
    pub fn anchor_workspace(&self) -> &'a str {
        match self {
            Self::Workspace { workspace_id } => workspace_id,
            Self::Web {
                anchor_workspace, ..
            } => anchor_workspace,
        }
    }
}

fn default_true() -> bool {
    true
}

/// 用户入口（侧栏、标题栏、信息条菜单等）点开锚点 workspace 时的行为，按 workspace 判定
/// 「主窗口」（用户 11-14 定：外置窗口插件缺省不建面板）：
/// - `Window`：它就是锚点 workspace 的主窗口，入口直接开窗，任何路径都不渲染面板；
/// - `Panel`：作者明确要面板，锚点 workspace 保留面板、没有主窗口；
/// - `Workspace`（缺省）：不表态。同一 workspace 下没有 `window` / `panel` 时，清单顺序第一个
///   「单实例且没有 `content`」的窗口成为主窗口，workspace 不建面板；没有这样的窗口才是普通面板。
///
/// 默认值不进签名字节（旧包签名不变），所以显式写 `workspace` 与不写等价，这是要「保留面板」
/// 必须另起 `panel` 取值的原因。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum PluginWindowLaunch {
    #[default]
    Workspace,
    Window,
    Panel,
}

impl PluginWindowLaunch {
    pub fn is_default(&self) -> bool {
        *self == Self::Workspace
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWindowContribution {
    pub id: String,
    /// 标题的「后半段」：宿主显示时强制加「插件名 · 」前缀。
    pub title: String,
    /// 必须引用同一清单的 `workspaces[].id`；见 [`Self::content`]。
    pub workspace: String,
    /// 网页内容；缺省表示加载 `workspace` 页面。缺省时整字段不进签名字节（旧包签名不变）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub content: Option<PluginWindowWebContent>,
    #[serde(default)]
    pub chrome: PluginWindowChrome,
    #[serde(default = "default_true")]
    pub resizable: bool,
    #[serde(default = "default_true")]
    pub taskbar: bool,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub transparent: bool,
    #[serde(default = "default_true")]
    pub shadow: bool,
    pub size: PluginWindowSize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub min_size: Option<PluginWindowSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub max_size: Option<PluginWindowSize>,
    #[serde(default)]
    pub position: PluginWindowPosition,
    #[serde(default = "default_true")]
    pub remember_bounds: bool,
    #[serde(default = "default_true")]
    pub single_instance: bool,
    /// 开机是否打开主窗口不看本字段，由用户选的「常驻 / 手动」决定（用户 11-14 定，Q-173）。
    /// 现用于：安装对话框首次安装时预选「常驻」（写在主窗口上才算）；旧版随启动设置的一次性迁移
    /// （`resident_migration`）。清单校验不再要求它与 `ui.window.autostart` 成对（0.4.5 取消）；
    /// 字段保留也为兼容旧清单与签名字节。
    #[serde(default)]
    pub open_on_startup: bool,
    /// 见 [`PluginWindowLaunch`]；`window` 要求 `single_instance`，且每个 workspace 至多一个；
    /// 同一 workspace 不能既有 `window` 又有 `panel`。
    // `default` 必须写在 `skip_serializing_if` 之后：specta 按顺序读 serde 属性，
    // `skip_serializing_if` 只在值为 `Option::is_none` 时才算可选，会覆盖前面的 `default`
    // 与 `#[specta(optional)]`；放在最后的 `default` 才让 TS 导出为 `launch?:`。
    #[serde(skip_serializing_if = "PluginWindowLaunch::is_default", default)]
    pub launch: PluginWindowLaunch,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub layouts: Vec<PluginWindowLayout>,
}

impl PluginWindowContribution {
    pub fn content(&self) -> PluginWindowContent<'_> {
        match &self.content {
            None => PluginWindowContent::Workspace {
                workspace_id: &self.workspace,
            },
            Some(web) => PluginWindowContent::Web {
                anchor_workspace: &self.workspace,
                web,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginPageContribution {
    pub id: String,
    pub title: String,
    pub workspace: String,
    /// `contributions.resources[].id`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginSurfaceKind {
    Workspace,
    Window,
    Page,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginSurfaceRef {
    pub kind: PluginSurfaceKind,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginProfileMenuItem {
    pub id: String,
    pub label: String,
    pub opens: PluginSurfaceRef,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginProfileItemContribution {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub menu: Vec<PluginProfileMenuItem>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub enum PluginEditorPriority {
    /// 作为该扩展名的默认打开方式候选。
    #[serde(rename = "default")]
    Preferred,
    /// 只出现在「打开方式」列表里。
    #[serde(rename = "option")]
    Alternative,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginEditorMode {
    Readonly,
    /// 可经 `editor.save_document` 写回绑定文件；还需授予 `editor.write_document`，
    /// 未授予时宿主按只读处理（写回返回 `PLUGIN_EDITOR_WRITE_DENIED`）。
    Readwrite,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginEditorContribution {
    pub id: String,
    pub title: String,
    pub workspace: String,
    pub extensions: Vec<String>,
    pub priority: PluginEditorPriority,
    pub mode: PluginEditorMode,
}
