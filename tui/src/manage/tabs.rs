//! 管理面板的页签、跳转入口和列表行（从 `manage/mod.rs` 拆出）。

use crate::protocol::manage::kinds;

/// 连接中心的命令（t1d）：没有单独的打开函数，跳转时直接按这条命令跑。
pub const CONNECT_COMMAND: &str = "connect";

/// 页签。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tab {
    #[default]
    Skills,
    Plugins,
    Mcp,
    Cli,
    /// 密码保管箱和 Agent 浏览器设置（宿主有这两项能力才显示，见 `manage/browser.rs`）。
    Browser,
    /// 别的面板的跳转入口。
    More,
}

pub const TABS: [Tab; 6] = [
    Tab::Skills,
    Tab::Plugins,
    Tab::Mcp,
    Tab::Cli,
    Tab::Browser,
    Tab::More,
];

impl Tab {
    /// 显示名的语言键。
    pub fn label(self) -> &'static str {
        match self {
            Self::Skills => "tui:manage.tab.skills",
            Self::Plugins => "tui:manage.tab.plugins",
            Self::Mcp => "tui:manage.tab.mcp",
            Self::Cli => "tui:manage.tab.cli",
            Self::Browser => "tui:manage.tab.browser",
            Self::More => "tui:manage.tab.more",
        }
    }

    /// 这个页签列哪一类项（「浏览器」「更多」不列项）。
    pub fn kind(self) -> Option<&'static str> {
        match self {
            Self::Skills => Some(kinds::SKILL),
            Self::Plugins => Some(kinds::PLUGIN),
            Self::Mcp => Some(kinds::MCP),
            Self::Cli => Some(kinds::CLI),
            Self::Browser | Self::More => None,
        }
    }

    /// 页签条上显不显示（「浏览器」要宿主有那两项能力）。
    pub fn shown(self) -> bool {
        match self {
            Self::Browser => super::browser::available(),
            _ => true,
        }
    }

    /// `/manage <页签>` 的参数（`plugins` 由命令直接转调插件面板，不走这里）。
    pub fn parse(arg: &str) -> Option<Self> {
        match arg {
            "skills" => Some(Self::Skills),
            "mcp" => Some(Self::Mcp),
            "cli" => Some(Self::Cli),
            "browser" if super::browser::available() => Some(Self::Browser),
            "more" => Some(Self::More),
            _ => None,
        }
    }

    pub fn of_kind(kind: &str) -> Option<Self> {
        TABS.into_iter().find(|tab| tab.kind() == Some(kind))
    }

    /// Tab / Shift+Tab 换到下一个 / 上一个显示着的页签。
    pub fn step(self, forward: bool) -> Self {
        self.step_in(forward, Tab::shown)
    }

    /// 同 [`Tab::step`]，跳过 `shown` 说不显示的页签（都不显示就停在原地）。
    pub fn step_in(self, forward: bool, shown: impl Fn(Tab) -> bool) -> Self {
        let mut at = TABS.iter().position(|t| *t == self).unwrap_or(0);
        for _ in 1..TABS.len() {
            at = if forward {
                (at + 1) % TABS.len()
            } else {
                (at + TABS.len() - 1) % TABS.len()
            };
            if shown(TABS[at]) {
                return TABS[at];
            }
        }
        self
    }
}

/// 跳到别的支的面板（`App::manage_jump` 按它分派，见 `manage/app.rs`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Jump {
    /// 连接中心（t1d 的 `/connect`）。
    Connect,
    /// 插件管理（t1d `App::plugin_manage_open()`）。
    PluginManage,
    /// 安装插件：先在面板里填路径，再转调 t1d `App::plugin_install_open(path)`。
    PluginInstall,
    /// 任务同步、接单、外部来源（t1e `App::sync_open()`）。
    Sync,
    /// 对话定时（t1e `App::schedule_open()`）。
    Schedule,
    /// 密钥分组（t1e `App::secret_groups_open()`）。
    SecretGroups,
}

pub const PLUGIN_JUMPS: [Jump; 2] = [Jump::PluginManage, Jump::PluginInstall];
pub const MORE_JUMPS: [Jump; 4] = [
    Jump::Connect,
    Jump::Sync,
    Jump::Schedule,
    Jump::SecretGroups,
];

impl Jump {
    pub fn label(self) -> &'static str {
        match self {
            Self::Connect => "tui:manage.jump.connect",
            Self::PluginManage => "tui:manage.jump.pluginManage",
            Self::PluginInstall => "tui:manage.jump.pluginInstall",
            Self::Sync => "tui:manage.jump.sync",
            Self::Schedule => "tui:manage.jump.schedule",
            Self::SecretGroups => "tui:manage.jump.secretGroups",
        }
    }

    /// 对方的命令名：命令表里认得（合进来了、宿主也支持）才列这一行。插件两项没有自己的命令。
    pub fn command(self) -> Option<&'static str> {
        match self {
            Self::Connect => Some(CONNECT_COMMAND),
            Self::Sync => Some("sync"),
            Self::Schedule => Some("schedule"),
            Self::SecretGroups => Some("secret-groups"),
            Self::PluginManage | Self::PluginInstall => None,
        }
    }

    pub fn shown(self) -> bool {
        self.command()
            .is_none_or(|name| crate::commands::find(name).is_some())
    }
}

/// 列表里的一行。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    Jump(Jump),
    /// MCP 页签的「新建服务器」（宿主有 `mcp.config` 才有）。
    NewMcp,
    /// `items` 里的下标。
    Item(usize),
}
