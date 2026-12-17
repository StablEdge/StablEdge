//! 纯终端代码托管（方案 C 支10b）：`/forge` 看和断开账号、从本机命令行工具导入账号、建远端仓库、
//! 查 / 建合并请求、看提交的 CI。
//!
//! 业务全在宿主（`forge.*`，同图形版 Git 状态栏里那几项）：这里只管参数解析与显示（[`app`]）。
//! 不开浮层：破坏性操作（断开账号、经明文 http 导入）先说清楚要做什么，用户在命令后面加确认词
//! 再敲一次才发，发时带 `confirm: true`。带仓库的操作按当前对话的项目取仓库根（`git.roots`，支10a）。
//! 设备码登录仍是 `/forge-login`（`/forge login` 转过去），个人令牌仍是 `/forge-token`。

mod app;
mod model;
mod platform_app;

pub use model::{import_error_key, parse_accounts, parse_importers, pick, Account};

use std::sync::atomic::{AtomicBool, Ordering};

use crate::commands::{Command, Group};
use crate::protocol::forge::capabilities;
use crate::protocol::host_info::HostInfo;

pub const COMMAND: &str = "forge";
/// 跟着界面语言变的别名（如中文界面的 `/代码托管`）。
pub const ALIAS_KEY: &str = "tui:forge.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
#[rustfmt::skip]
pub const GROUP: Group = Group {
    commands: &[
        Command { name: COMMAND, aliases: &[], args: "tui:forge.command.args", desc: "tui:forge.command.desc" },
    ],
    aliases: &[(COMMAND, ALIAS_KEY)],
    visible: command_visible,
    run: crate::app::App::forge_command,
};

/// 子命令与开关（英文字面，用法说明走语言键）。
pub mod subs {
    pub const ACCOUNTS: &str = "accounts";
    pub const LOGIN: &str = "login";
    pub const IMPORT: &str = "import";
    pub const REMOVE: &str = "remove";
    pub const NAMESPACES: &str = "namespaces";
    pub const REPO: &str = "repo";
    pub const MR: &str = "mr";
    pub const MR_CREATE: &str = "create";
    pub const CI: &str = "ci";
}

pub mod flags {
    pub const REFERENCE: &str = "--reference";
    pub const INSECURE: &str = "--insecure";
    pub const ACCOUNT: &str = "--account";
    pub const NAMESPACE: &str = "--namespace";
    pub const PUBLIC: &str = "--public";
    pub const SSH: &str = "--ssh";
    pub const EXISTING: &str = "--existing";
    pub const TARGET: &str = "--target";
    pub const DRAFT: &str = "--draft";
}

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这一族记在这里。
static ON: AtomicBool = AtomicBool::new(false);

/// 记下宿主报的能力（`apply_hello` 调）。
pub fn publish_available(host: &HostInfo) {
    ON.store(host.lists(capabilities::ACCOUNTS), Ordering::Relaxed);
}

/// 这条命令现在列不列；不是本组的命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    (name == COMMAND).then(|| ON.load(Ordering::Relaxed))
}

/// 解析好的一条子命令。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Sub {
    Accounts,
    Login(String),
    Importers,
    Import {
        platform: String,
        host: Option<String>,
        reference: bool,
        insecure: bool,
        confirmed: bool,
    },
    Remove {
        which: String,
        confirmed: bool,
    },
    Namespaces {
        account: Option<String>,
    },
    Repo {
        name: String,
        account: Option<String>,
        namespace: Option<String>,
        public: bool,
        ssh: bool,
        existing: bool,
    },
    MrFind,
    MrCreate {
        title: String,
        target: Option<String>,
        draft: bool,
    },
    /// 不给提交号时查当前提交。
    Ci {
        commit: Option<String>,
    },
}

/// 用法不对时提示哪一句（语言键）。
pub type Usage = &'static str;
pub const USAGE_ALL: Usage = "tui:forge.usage.all";
pub const USAGE_IMPORT: Usage = "tui:forge.usage.import";
pub const USAGE_REMOVE: Usage = "tui:forge.usage.remove";
pub const USAGE_REPO: Usage = "tui:forge.usage.repo";
pub const USAGE_MR: Usage = "tui:forge.usage.mr";
pub const USAGE_CI: Usage = "tui:forge.usage.ci";

/// 拆出开关：带值的开关（`--account x`）取下一个词，不带值的记个有；其余按原顺序留作位置参数。
struct Words {
    positional: Vec<String>,
    switches: Vec<String>,
    values: Vec<(String, String)>,
    /// 最后一个位置参数是确认词时拿掉并记下。
    confirmed: bool,
}

const VALUED: [&str; 3] = [flags::ACCOUNT, flags::NAMESPACE, flags::TARGET];

fn split(words: &[String]) -> Result<Words, ()> {
    let mut out = Words {
        positional: Vec::new(),
        switches: Vec::new(),
        values: Vec::new(),
        confirmed: false,
    };
    let mut iter = words.iter();
    while let Some(word) = iter.next() {
        if VALUED.contains(&word.as_str()) {
            let value = iter.next().ok_or(())?;
            out.values.push((word.clone(), value.clone()));
        } else if word.starts_with("--") {
            out.switches.push(word.clone());
        } else {
            out.positional.push(word.clone());
        }
    }
    if out
        .positional
        .last()
        .is_some_and(|w| crate::doc::is_confirm_word(w))
    {
        out.positional.pop();
        out.confirmed = true;
    }
    Ok(out)
}

impl Words {
    fn has(&self, flag: &str) -> bool {
        self.switches.iter().any(|s| s == flag)
    }

    fn value(&self, flag: &str) -> Option<String> {
        self.values
            .iter()
            .find(|(name, _)| name == flag)
            .map(|(_, v)| v.clone())
    }

    /// 这条子命令只认这些不带值的开关。
    fn only(&self, allowed: &[&str]) -> bool {
        self.switches.iter().all(|s| allowed.contains(&s.as_str()))
    }
}

/// 解析 `/forge` 后面的词（已按空白拆好，引号里的不拆）。
pub fn parse(words: &[String]) -> Result<Sub, Usage> {
    let Some((sub, rest)) = words.split_first() else {
        return Ok(Sub::Accounts);
    };
    let w = split(rest).map_err(|_| usage_of(sub))?;
    let mut positional = w.positional.clone().into_iter();
    let sub = match sub.as_str() {
        subs::ACCOUNTS if rest.is_empty() => Sub::Accounts,
        subs::LOGIN if rest.len() <= 1 && w.only(&[]) => {
            Sub::Login(positional.next().unwrap_or_default())
        }
        subs::IMPORT if rest.is_empty() => Sub::Importers,
        subs::IMPORT if w.only(&[flags::REFERENCE, flags::INSECURE]) => Sub::Import {
            platform: positional.next().ok_or(USAGE_IMPORT)?,
            host: positional.next(),
            reference: w.has(flags::REFERENCE),
            insecure: w.has(flags::INSECURE),
            confirmed: w.confirmed,
        },
        subs::REMOVE if w.only(&[]) => Sub::Remove {
            which: positional.next().ok_or(USAGE_REMOVE)?,
            confirmed: w.confirmed,
        },
        subs::NAMESPACES if w.only(&[]) => Sub::Namespaces {
            account: positional.next(),
        },
        subs::REPO if w.only(&[flags::PUBLIC, flags::SSH, flags::EXISTING]) => Sub::Repo {
            name: positional.next().ok_or(USAGE_REPO)?,
            account: w.value(flags::ACCOUNT),
            namespace: w.value(flags::NAMESPACE),
            public: w.has(flags::PUBLIC),
            ssh: w.has(flags::SSH),
            existing: w.has(flags::EXISTING),
        },
        subs::MR if rest.is_empty() => Sub::MrFind,
        subs::MR if rest[0] == subs::MR_CREATE && w.only(&[flags::DRAFT]) => {
            let title: Vec<String> = positional.by_ref().skip(1).collect();
            if title.is_empty() {
                return Err(USAGE_MR);
            }
            Sub::MrCreate {
                title: title.join(" "),
                target: w.value(flags::TARGET),
                draft: w.has(flags::DRAFT),
            }
        }
        subs::CI if w.only(&[]) => Sub::Ci {
            commit: positional.next(),
        },
        other => return Err(usage_of(other)),
    };
    // 多给的位置参数（如 `remove 1 2`）按用法不对处理。
    if positional.next().is_some() {
        return Err(usage_of(&words[0]));
    }
    Ok(sub)
}

fn usage_of(sub: &str) -> Usage {
    match sub {
        subs::IMPORT => USAGE_IMPORT,
        subs::REMOVE => USAGE_REMOVE,
        subs::REPO => USAGE_REPO,
        subs::MR => USAGE_MR,
        subs::CI => USAGE_CI,
        _ => USAGE_ALL,
    }
}

#[cfg(test)]
#[path = "forge_tests.rs"]
mod tests;
