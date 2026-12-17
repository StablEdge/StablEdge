//! 「/」浮层的数据与按键（设计稿 §4.1）：命令在前，能力在后；选中能力变成输入框里的标签。
//! 命令来自 [`COMMANDS`]（单一来源），能力来自宿主 `capabilities.list`。

mod keys;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use crate::app::{App, Overlay};
use crate::commands::{localized_alias, Command, COMMANDS};
use crate::editor::Chip;
use crate::protocol::host_info::{HostInfo, CLI_LOGIN, MCP_OAUTH, PLUGIN_OAUTH};
use crate::protocol::methods;

/// 能授权的两类条目（`capabilities.list` 的 `kind`）。
pub const KIND_PLUGIN: &str = "plugin";
pub const KIND_MCP: &str = "mcp";
/// CLI 目录条目：要登录的带 `login: device | terminal`（不用登录就不带）。
pub const KIND_CLI: &str = "cli";

/// 页签：（显示名，能力种类；`None` 是全部 / 命令）。显示名是语言键或不翻译的专名，
/// 渲染时走 [`crate::commands::desc_text`]。
pub const TABS: [(&str, Option<&str>); 7] = [
    ("tui:chat.slash.tab.all", None),
    ("tui:chat.slash.tab.commands", None),
    ("tui:chat.slash.tab.packs", Some("pack")),
    ("tui:chat.slash.tab.skills", Some("skill")),
    ("tui:chat.slash.tab.plugins", Some(KIND_PLUGIN)),
    ("MCP", Some(KIND_MCP)),
    ("CLI", Some(KIND_CLI)),
];
const TAB_ALL: usize = 0;
pub const TAB_COMMANDS: usize = 1;
/// 「全部」页签里每类最多列几个。
pub const ALL_COMMANDS: usize = 3;
pub const ALL_PER_KIND: usize = 2;

#[derive(Clone, Debug, Default)]
pub struct Capability {
    pub kind: String,
    /// 引用目标（插进消息时用）。
    pub id: String,
    pub name: String,
    pub description: String,
    pub available: bool,
    /// 不可用的原因，或右侧的补充说明（「常驻」「12 个工具」）。
    pub note: String,
    /// 说明用灰字（「需浏览器授权」「未授权」：能选，但用到授权时会失败）。
    pub note_muted: bool,
    /// 能用、还没授权、宿主又能在终端里授权：Enter 发起授权，Tab 照旧引用。
    pub auth_entry: bool,
}

/// 能力条目里「要授权」「已授权」的字段（方案 C 新增，旧宿主不带）。
const NEEDS_OAUTH_FIELD: &str = "needs_oauth";
const OAUTH_AUTHORIZED_FIELD: &str = "oauth_authorized";
const NEEDS_BROWSER_AUTH_KEY: &str = "tui:chat.slash.needsBrowserAuth";
const UNAUTHORIZED_KEY: &str = "tui:oauth.slash.unauthorized";
const LOGIN_FIELD: &str = "login";
const NEEDS_LOGIN_KEY: &str = "tui:oauth.slash.needsLogin";

/// 这一类条目宿主能不能在终端里授权（能力必须宿主明确列出）。
fn oauth_supported(host: &HostInfo, kind: &str) -> bool {
    match kind {
        KIND_PLUGIN => host.has(PLUGIN_OAUTH),
        KIND_MCP => host.has(MCP_OAUTH),
        _ => false,
    }
}

fn str_of(o: &Value, k: &str) -> String {
    o.get(k)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 右侧说明：不可用的原因 > 标签（「常驻」）> 工具数 / 成员数。
fn note_of(o: &Value, available: bool) -> String {
    let reason = str_of(o, "reason");
    if !available && !reason.is_empty() {
        return reason;
    }
    let tag = str_of(o, "tag");
    if !tag.is_empty() {
        return tag;
    }
    if let Some(tools) = o
        .get("tools")
        .and_then(Value::as_array)
        .filter(|t| !t.is_empty())
    {
        return t!("tui:chat.slash.tools", count = tools.len());
    }
    match o.get("count").and_then(Value::as_u64) {
        Some(n) if n > 0 => t!("tui:chat.slash.members", count = n),
        _ => String::new(),
    }
}

/// 宿主 `capabilities.list`：`{groups:[{kind, items:[{id, name, description, available, reason?, tag?, count?,
/// tools?, needs_oauth?, oauth_authorized?}]}]}`。`needs_oauth` 的条目：宿主不能在终端授权（没列
/// `plugin.oauth` / `mcp.oauth`）时右侧换成灰色的「需浏览器授权」；能授权但还没授权时换成「未授权」并给入口。
pub fn parse_capabilities(v: &Value, host: &HostInfo) -> Vec<Capability> {
    let groups = v
        .get("groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for group in &groups {
        let kind = str_of(group, "kind");
        for o in group
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let available = o.get("available").and_then(Value::as_bool) != Some(false);
            let id = str_of(o, "id");
            let name = match str_of(o, "name") {
                n if n.is_empty() => id.clone(),
                n => n,
            };
            if id.is_empty() {
                continue;
            }
            let flag = |key: &str| o.get(key).and_then(Value::as_bool) == Some(true);
            let needs_oauth = flag(NEEDS_OAUTH_FIELD);
            let supported = oauth_supported(host, &kind);
            let needs_browser = needs_oauth && !supported;
            // CLI 要登录：宿主报了 `cli.login` 才给入口，否则照旧。
            let cli_login = kind == KIND_CLI
                && host.has(CLI_LOGIN)
                && o.get(LOGIN_FIELD)
                    .and_then(Value::as_str)
                    .is_some_and(|l| !l.is_empty());
            // 停用的不给入口：照旧说原因。
            let oauth_entry = needs_oauth && supported && !flag(OAUTH_AUTHORIZED_FIELD);
            let auth_entry = available && (oauth_entry || cli_login);
            let note = match (needs_browser, auth_entry) {
                (true, _) => t!(NEEDS_BROWSER_AUTH_KEY),
                (_, true) if cli_login => t!(NEEDS_LOGIN_KEY),
                (_, true) => t!(UNAUTHORIZED_KEY),
                _ => note_of(o, available),
            };
            out.push(Capability {
                kind: kind.clone(),
                id,
                name,
                description: str_of(o, "description"),
                available,
                note,
                note_muted: needs_browser || auth_entry,
                auth_entry,
            });
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pick {
    Command(usize),
    Cap(usize),
}

/// 浮层里的一行。
pub enum Row {
    /// 分类标题：名字、总数、其余几个（「全部」页签里截了的）。
    Header {
        label: &'static str,
        total: usize,
        more: usize,
        tab: usize,
    },
    /// 「能力」分隔线。
    CapsRule,
    Item(Pick),
}

pub struct SlashMenu {
    pub tab: usize,
    pub cursor: usize,
    /// 行首打的 `/`（列命令和能力）；句中只列能力。
    pub line_start: bool,
    pub filter: String,
}

fn command_hit(c: &Command, f: &str) -> bool {
    crate::commands::visible(c)
        && (f.is_empty()
            || c.name.starts_with(f)
            || c.aliases.iter().any(|a| a.starts_with(f))
            || localized_alias(c.name).is_some_and(|a| a.starts_with(f))
            || crate::commands::desc_text(c.desc).contains(f))
}

fn cap_hit(c: &Capability, f: &str) -> bool {
    let f = f.to_lowercase();
    f.is_empty() || c.name.to_lowercase().contains(&f) || c.description.to_lowercase().contains(&f)
}

impl SlashMenu {
    /// 按页签和筛选词排出的行。
    pub fn rows(&self, caps: &[Capability]) -> Vec<Row> {
        let mut rows = Vec::new();
        let all = self.tab == TAB_ALL;
        // `/mcp:` 这类写法直达分类。
        let (filter, kind_filter) = match self.filter.split_once(':') {
            Some((k, rest)) => (rest, TABS.iter().position(|(_, kind)| *kind == Some(k))),
            None => (self.filter.as_str(), None),
        };
        let tab = kind_filter.unwrap_or(self.tab);
        if self.line_start && kind_filter.is_none() && (all || tab == TAB_COMMANDS) {
            let mut hits: Vec<usize> = (0..COMMANDS.len())
                .filter(|&i| command_hit(&COMMANDS[i], filter))
                .collect();
            // 完全打对的排第一（`/mode` 不被 `/model` 抢走 Enter）。
            hits.sort_by_key(|&i| {
                let c = &COMMANDS[i];
                c.name != filter && !c.aliases.contains(&filter)
            });
            if !hits.is_empty() {
                let shown = if all { ALL_COMMANDS } else { hits.len() };
                rows.push(Row::Header {
                    label: TABS[TAB_COMMANDS].0,
                    total: hits.len(),
                    more: hits.len().saturating_sub(shown),
                    tab: TAB_COMMANDS,
                });
                rows.extend(
                    hits.iter()
                        .take(shown)
                        .map(|&i| Row::Item(Pick::Command(i))),
                );
            }
        }
        if tab == TAB_COMMANDS {
            return rows;
        }
        let mut caps_rows = Vec::new();
        for (t, (label, kind)) in TABS.iter().enumerate().skip(2) {
            if tab != TAB_ALL && tab != t {
                continue;
            }
            let hits: Vec<usize> = (0..caps.len())
                .filter(|&i| Some(caps[i].kind.as_str()) == *kind && cap_hit(&caps[i], filter))
                .collect();
            if hits.is_empty() {
                continue;
            }
            let shown = if tab == TAB_ALL {
                ALL_PER_KIND
            } else {
                hits.len()
            };
            caps_rows.push(Row::Header {
                label,
                total: hits.len(),
                more: hits.len().saturating_sub(shown),
                tab: t,
            });
            caps_rows.extend(hits.iter().take(shown).map(|&i| Row::Item(Pick::Cap(i))));
        }
        if !caps_rows.is_empty() {
            rows.push(Row::CapsRule);
            rows.extend(caps_rows);
        }
        rows
    }

    pub fn picks(&self, caps: &[Capability]) -> Vec<Pick> {
        self.rows(caps)
            .into_iter()
            .filter_map(|r| match r {
                Row::Item(p) => Some(p),
                _ => None,
            })
            .collect()
    }

    /// 每个页签有几项（标签上的数字）。
    pub fn counts(&self, caps: &[Capability]) -> Vec<usize> {
        let commands = if self.line_start {
            COMMANDS
                .iter()
                .filter(|c| crate::commands::visible(c))
                .count()
        } else {
            0
        };
        let mut out = vec![commands + caps.len(), commands];
        for (_, kind) in TABS.iter().skip(2) {
            out.push(
                caps.iter()
                    .filter(|c| Some(c.kind.as_str()) == *kind)
                    .count(),
            );
        }
        out
    }
}

/// 光标前的文字是不是「/」浮层的触发：行首 `/xx` 或句中 ` /xx`。返回（是否行首，筛选词）。
pub fn trigger(before: &str) -> Option<(bool, String)> {
    let slash = before.rfind('/')?;
    let word = &before[slash + 1..];
    if word.contains(char::is_whitespace) {
        return None;
    }
    let head = &before[..slash];
    if head.trim().is_empty() && !head.contains('\n') {
        return Some((true, word.to_owned()));
    }
    head.ends_with(char::is_whitespace)
        .then(|| (false, word.to_owned()))
}

#[cfg(test)]
#[path = "menu_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "oauth_tests.rs"]
mod oauth_tests;
