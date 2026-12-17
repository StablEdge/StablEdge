//! Q315 路由枚举的登记表（[`super`] 的测试辅助），按能力分文件：[`sources`] 路由源码、
//! [`exec_routes`] 执行类路由、[`exempt`] 豁免路由、[`mcp_install`] MCP 安装模块的源码表，
//! office 族的登记拆在 [`office`]。本文件放 merge 子路由登记，并用 [`join`] 把 office 族拼进总表。
//! 各文件的 `include_str!` 路径相对本目录，比 `server/` 多一层 `../`。

mod exec_routes;
mod exempt;
mod mcp_install;
mod office;
mod sources;

pub(super) use exec_routes::{CAP, EXEC_CAP_ROUTES};
use exempt::EXEMPT_BASE;
pub(super) use mcp_install::{MCP_INSTALL_FORBIDDEN, MCP_INSTALL_SOURCES};
pub(super) use sources::{
    BROWSER_EXEC_GATE, BROWSER_WRITE_GATE, CLI, EXEC_GATE, ROUTES_MOD, SERVER, SHELL_PROFILE,
    SKILL, WEB, WORKER, WORKSPACE_INVOKE,
};
use sources::{MCP, MCP_INSTALL, MEDIA_TRANSCRIBE, THEME};

/// 子路由源码表：(模块路径, 源码)。
pub(super) type Subrouters = &'static [(&'static str, &'static str)];

/// 路由族聚合函数在 MERGED 里的键：可以挂多份子路由源码（其余 merge 只能挂它自己一份）。
pub(super) const AGGREGATES: &[&str] = &[
    "routes::local_ability_routers",
    "routes::office_extra_routers",
];

/// `routes::local_ability_routers` 合进来的子路由（函数体里的 `<模块>::router()` 必须正好是这几个）。
pub(super) const LOCAL_ABILITY: Subrouters = &[
    ("routes::mcp", MCP),
    ("routes::mcp_install", MCP_INSTALL),
    ("routes::cli", CLI),
    ("routes::media_transcribe", MEDIA_TRANSCRIBE),
    ("routes::theme", THEME),
];

/// `build_router` merge 的表达式（`<模块>::router()` 记模块路径，聚合函数记函数路径）→ 它带进来的
/// 子路由源码。新增 merge 不登记这里、或聚合函数里多 / 少了子路由，完整性检查都会挂。
pub(super) const MERGED: &[(&str, Subrouters)] =
    &join::<_, { MERGED_BASE.len() + office::MERGED.len() }>(MERGED_BASE, office::MERGED);

/// office 族以外的 merge 登记（office 族见 [`office::MERGED`]）。
const MERGED_BASE: &[(&str, Subrouters)] = &[
    (
        "routes::peer",
        &[("routes::peer", include_str!("../routes/peer.rs"))],
    ),
    (
        "crate::thread_question::routes",
        &[(
            "crate::thread_question::routes",
            include_str!("../../../thread_question/routes.rs"),
        )],
    ),
    (
        "crate::task_sched::thread::routes",
        &[(
            "crate::task_sched::thread::routes",
            include_str!("../../../task_sched/thread/routes.rs"),
        )],
    ),
    (
        "routes::skill_install",
        &[(
            "routes::skill_install",
            include_str!("../routes/skill_install.rs"),
        )],
    ),
    ("routes::local_ability_routers", LOCAL_ABILITY),
    (
        "routes::plugin_activation",
        &[(
            "routes::plugin_activation",
            include_str!("../routes/plugin_activation.rs"),
        )],
    ),
    (
        "routes::cloud_drive",
        &[(
            "routes::cloud_drive",
            include_str!("../routes/cloud_drive.rs"),
        )],
    ),
    (
        "routes::issue_agent_routes",
        &[(
            "routes::issue_agent_routes",
            include_str!("../routes/issue_agent_routes.rs"),
        )],
    ),
    (
        "routes::subagent_report",
        &[(
            "routes::subagent_report",
            include_str!("../routes/subagent_report.rs"),
        )],
    ),
];

/// 非执行类路由与原因（文件读写、代码托管 / issue / cicd 通道按需求保留）。
pub(super) const EXEMPT: &[(&str, &str)] =
    &join::<_, { EXEMPT_BASE.len() + office::EXEMPT.len() }>(EXEMPT_BASE, office::EXEMPT);

/// 编译期把两张登记表首尾相接（切片没有现成的 const 拼接）：`N` 必须正好是两表长度之和，
/// `head` 不能为空；不符时常量求值失败、编译不过。
const fn join<T: Copy, const N: usize>(head: &[T], tail: &[T]) -> [T; N] {
    assert!(head.len() + tail.len() == N, "登记表拼接长度不符");
    let mut out = [head[0]; N];
    let mut i = 0;
    while i < N {
        out[i] = if i < head.len() {
            head[i]
        } else {
            tail[i - head.len()]
        };
        i += 1;
    }
    out
}
