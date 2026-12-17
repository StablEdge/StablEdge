//! 汇总：平台目录 + 代码托管账号 + 任务侧投影 → 总览。不含 Tauri 依赖，便于测试。
//!
//! 读不出来的地方不让整个总览失败：对应的卡片标 `read_failed`，其余平台照常显示。
//!
//! 内置平台的任务同步投影只属于团队版（Q-604 乙）；StablEdge Me 档没有任务同步保险箱，那两张卡只列账号。

use super::catalog::{forge_platform_id, CatalogEntry, CATALOG};
use super::forge_view;
#[cfg(not(feature = "me"))]
use super::task_view::Vault;
use super::task_view::{self, TaskSection, TaskSources};
use super::types::{ConnectCategory, ConnectHubOverview, ConnectPlatformId, ConnectPlatformView};
use crate::forge::gh_reference_health;
use crate::forge::store::AccountStore;
use crate::forge::types::ForgeAccountInfo;
use crate::issues::intake::settings;
use crate::issues::platform;
#[cfg(not(feature = "me"))]
use crate::issues::platform::adapters::connect_task_view as team_view;
use rusqlite::Connection;

/// 总览要读的几处存储和当前版本。
pub struct HubEnv<'a> {
    /// 任务同步保险箱（只有团队版）。
    #[cfg(not(feature = "me"))]
    pub vault: &'a Vault<'a>,
    /// 代码托管账号存储；`None` 按「没有账号」处理。
    pub forge: Option<&'a AccountStore>,
    pub team_edition: bool,
}

/// 任务侧来源在当前版本有没有：按平台规格表的版本开关（飞书项目只在团队版；飞书接收跟
/// `FEISHU_TEAM_ONLY` 走，Q160 起个人版也放开）。没有任务侧来源的平台不受限。
fn task_source_allowed(entry: &CatalogEntry, team_edition: bool) -> bool {
    entry
        .task_source
        .and_then(platform::spec_of)
        .is_none_or(|spec| spec.edition.allows(team_edition))
}

/// 当前版本提不提供这个平台：任务跟踪类（整张卡都是任务侧）跟任务来源的版本开关走，
/// 其余都提供（代码托管、消息渠道本身不受任务侧开关影响）。
fn available(entry: &CatalogEntry, team_edition: bool) -> bool {
    entry.category != ConnectCategory::Tracker || task_source_allowed(entry, team_edition)
}

/// 平台的任务侧投影；没有任务侧内容、或当前版本没有这个任务来源的平台返回空。
fn task_section(entry: &CatalogEntry, src: &TaskSources<'_>, team_edition: bool) -> TaskSection {
    if !task_source_allowed(entry, team_edition) {
        return TaskSection::default();
    }
    match entry.platform {
        #[cfg(not(feature = "me"))]
        ConnectPlatformId::Github => team_view::github(src),
        #[cfg(not(feature = "me"))]
        ConnectPlatformId::FeishuProject => team_view::feishu_project(src),
        ConnectPlatformId::Lark => task_view::lark_intake(src),
        // TODO(P5): 外部平台（`task_source` 指向规格表里的非内置行）的任务侧投影。
        _ => TaskSection::default(),
    }
}

fn platform_view(
    entry: &CatalogEntry,
    src: &TaskSources<'_>,
    accounts_failed: bool,
    team_edition: bool,
) -> ConnectPlatformView {
    let mut identities: Vec<_> = src
        .accounts
        .iter()
        .filter(|account| forge_platform_id(account.platform) == entry.platform)
        .map(|account| forge_view::identity(account, entry))
        .collect();
    let task = task_section(entry, src, team_edition);
    identities.extend(task.identities);
    ConnectPlatformView {
        platform: entry.platform,
        category: entry.category,
        self_hosted: entry.self_hosted,
        available: available(entry, team_edition),
        capabilities: entry.support(),
        identities,
        bindings: task.bindings,
        read_failed: task.read_failed
            || (accounts_failed && entry.category == ConnectCategory::Forge),
    }
}

/// 连接与账号中心的总览：全部平台，按目录顺序。
pub fn overview(conn: &Connection, env: &HubEnv<'_>) -> ConnectHubOverview {
    // 跟随 GitHub CLI 登录的账号核对不了 gh 时的提示，和账号列表命令同一个来源。
    let listed = env.forge.map_or_else(
        || Ok(Vec::new()),
        |store| {
            store
                .list()
                .map(|accounts| gh_reference_health::annotate(store, accounts))
        },
    );
    let accounts_failed = listed.is_err();
    let accounts: Vec<ForgeAccountInfo> = listed.unwrap_or_default();
    let intake = settings::load(conn).ok();
    let src = TaskSources {
        conn,
        #[cfg(not(feature = "me"))]
        vault: env.vault,
        #[cfg(not(feature = "me"))]
        forge: env.forge,
        accounts: &accounts,
        intake: intake.as_ref(),
    };
    ConnectHubOverview {
        platforms: CATALOG
            .iter()
            .map(|entry| platform_view(entry, &src, accounts_failed, env.team_edition))
            .collect(),
    }
}
