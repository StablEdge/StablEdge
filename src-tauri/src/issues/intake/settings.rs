//! 准入设置：模式、白名单、bot 名单、各来源配置。存在 `issue_intake_setting`，不含任何凭据：
//! GitHub 令牌与 41-4 共用 Keyring 条目（见 [`super::credentials`]）；飞书用远端控制里的账号。

use super::constants::{GITHUB_ACCOUNT_KEY_MAX_CHARS, JUDGE_MODEL_KEY_MAX_CHARS, LIST_MAX_ITEMS};
use super::notify_watch::{self, NotifyWatchEntry};
use super::public_types::RepoAccess;
use super::source_settings::{self, SourceSetting};
use super::types::{IntakeMode, IntakeSource};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub use super::settings_store::{load, save, set_github_login};

/// 名单项里表示「这个来源的任何人（非机器人）」。
pub const WILDCARD: &str = "*";
/// 名单项格式：`<来源>:<发起人>`，如 `github:octocat`、`feishu:ou_xxx`、`github:*`、
/// `feishu_project:<user_key>`。只在第一个冒号处切分。
pub const ENTRY_SEPARATOR: char = ':';

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GithubIntakeSettings {
    pub enabled: bool,
    /// 令牌对应的 GitHub login，由连接校验写入；用来认 @ 我、assignee 与本人发的评论。
    #[serde(default)]
    pub login: String,
    /// 轮询的仓库 `owner/repo`。
    pub repos: Vec<String>,
    /// 每个仓库按私有还是公开处理（Q308）。没写的仓库按私有（旧数据没有这个字段，行为不变）。
    #[serde(default)]
    #[specta(optional)]
    pub repo_access: BTreeMap<String, RepoAccess>,
    /// 任务侧（任务同步、接单、回写）用「代码托管」里哪个 github.com 账号：账号的 `key`。
    /// 空串 = 没指定，取登记顺序第一个；指定的账号已不在时同样按没指定处理
    /// （见 `issues::forge_credential`）。旧数据没有这个字段，行为不变。
    #[serde(default)]
    #[specta(optional)]
    pub account_key: String,
}

impl GithubIntakeSettings {
    /// 这个仓库按私有还是公开处理；仓库名不分大小写，没写的按私有。
    pub fn access_of(&self, repo: &str) -> RepoAccess {
        self.repo_access
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(repo.trim()))
            .map(|(_, access)| *access)
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FeishuIntakeSettings {
    pub enabled: bool,
    /// 本人 open_id。设置页已不再提供输入；有值时 `gate::self_actor` 仍用它认出本人发的消息，
    /// 为空不影响判定。TODO(0.4.6 2026-11-03): 评估改用渠道侧身份后清理。
    pub self_open_id: String,
    /// 任务群（chat_id）：在所选飞书账号已放行的会话里勾选。
    pub chat_ids: Vec<String>,
    /// 使用远端控制里的哪个飞书账号（channel 的 Lark `account_id`，即 app_id）。有值时飞书派任务经
    /// 渠道长连接到达（`channel_hook`）；为空即未选择飞书账号，飞书派任务不工作。
    /// TODO(0.4.6 2026-11-04): 每个任务群记归属账号、补拉帧按账号路由（目前所有群都走这一个账号）。
    #[serde(default)]
    pub account_id: String,
}

impl FeishuIntakeSettings {
    /// 是否已选择远端控制里的飞书账号。
    pub fn uses_channel(&self) -> bool {
        !self.account_id.trim().is_empty()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamIntakeSettings {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeSettings {
    pub mode: IntakeMode,
    /// 白名单：只有名单里的人派的任务才进待接入。
    pub allowlist: Vec<String>,
    /// bot 名单：机器人只认这里，且永远按推断强度处理。
    pub bots: Vec<String>,
    pub github: GithubIntakeSettings,
    pub feishu: FeishuIntakeSettings,
    /// 团队指派开关 0.4.6 已删，不再生效。字段留着只为老版本能解析（老版本这里没有 default），
    /// 保存时恒写 `enabled: false`。
    #[serde(default)]
    #[specta(optional)]
    pub team: TeamIntakeSettings,
    /// 研判用的模型；`None` 跟随 Agent 模型。sidecar 解析不到时回落到后台模型（不让研判失败）。
    #[serde(default)]
    #[specta(optional)]
    pub judge_model_key: Option<String>,
    /// 外部任务的提醒名单（Q332，全局一份）：只决定外部人员的单提不提醒，与上面的准入白名单无关。
    /// 只由宿主命令 `issue_intake_notify_watch_set` 写入；保存设置时沿用已存的名单。
    #[serde(default)]
    #[specta(optional)]
    pub notify_watch: Vec<NotifyWatchEntry>,
    /// 外部平台来源（0.4.7 §A2）的开关、模式、白名单，键是 SourceId（[`source_settings`]）。
    /// 只由宿主命令写；保存整份设置时沿用已存的值（同 `notify_watch`）。旧版没有这个键。
    #[serde(default)]
    #[specta(optional)]
    pub sources: BTreeMap<String, SourceSetting>,
}

impl Default for IntakeSettings {
    fn default() -> Self {
        Self {
            mode: IntakeMode::Observe,
            allowlist: Vec::new(),
            bots: Vec::new(),
            github: GithubIntakeSettings::default(),
            feishu: FeishuIntakeSettings::default(),
            team: TeamIntakeSettings::default(),
            judge_model_key: None,
            notify_watch: Vec::new(),
            sources: BTreeMap::new(),
        }
    }
}

impl IntakeSettings {
    /// 飞书项目没有准入侧开关：变更只从 41-4 的拉取进来，绑定启用即启用；
    /// 是否进待接入由白名单（`feishu_project:<user_key>`，默认空）决定。
    pub fn source_enabled(&self, source: IntakeSource) -> bool {
        match source {
            IntakeSource::Github => self.github.enabled,
            IntakeSource::Feishu => self.feishu.enabled,
            // 团队指派开关已删（0.4.6），老数据里是 true 也不放行（失败即关闭）。
            IntakeSource::Team => false,
            // Agent 新建的待办总是先进待接入，由本人决定（Q98）；没有开关。
            IntakeSource::FeishuProject | IntakeSource::Agent => true,
            // 同事转发没有准入侧开关：本人提交（`TriggerOrigin::LocalUser`）不看名单；其他路径一律要求
            // 白名单 `colleague:<user_uuid>`（默认空 = 不进）。
            IntakeSource::Colleague => true,
            // 外部平台只看 `sources[id].enabled`，没写按关（失败即关闭）。
            IntakeSource::External(id) => source_settings::enabled(self, id),
        }
    }
}

/// 名单里是否有这个发起人（`*` 只放行非机器人）。大小写不敏感：GitHub login 不分大小写。
pub fn listed(list: &[String], source: IntakeSource, actor: &str, allow_wildcard: bool) -> bool {
    list.iter().any(|entry| {
        let Some((src, who)) = entry.split_once(ENTRY_SEPARATOR) else {
            return false;
        };
        src.trim() == source.as_str()
            && (who.trim().eq_ignore_ascii_case(actor)
                || (allow_wildcard && who.trim() == WILDCARD))
    })
}

fn trimmed(items: &[String]) -> impl Iterator<Item = String> + '_ {
    items
        .iter()
        .map(|item| item.trim().to_owned())
        .filter(|item| !item.is_empty())
}

fn clean_list(field: &str, items: &[String]) -> IssueResult<Vec<String>> {
    let mut out: Vec<String> = trimmed(items).collect();
    out.sort();
    out.dedup();
    within_limit(field, out)
}

/// 只去重、不排序：任务群的补拉与校验都按用户勾选的顺序逐个走。
fn clean_ordered_list(field: &str, items: &[String]) -> IssueResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for item in trimmed(items) {
        if !out.contains(&item) {
            out.push(item);
        }
    }
    within_limit(field, out)
}

fn within_limit(field: &str, out: Vec<String>) -> IssueResult<Vec<String>> {
    if out.len() > LIST_MAX_ITEMS {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("{field}最多 {LIST_MAX_ITEMS} 项"),
        ));
    }
    Ok(out)
}

fn clean_entries(field: &str, items: &[String]) -> IssueResult<Vec<String>> {
    let out = clean_list(field, items)?;
    for entry in &out {
        let valid = entry.split_once(ENTRY_SEPARATOR).is_some_and(|(src, who)| {
            // 名单暂只认内置来源；外部平台的名单随 P5 的 `sources` 设置一起放开。
            IntakeSource::parse_builtin(src.trim()).is_some() && !who.trim().is_empty()
        });
        if !valid {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                format!("{field}的「{entry}」要写成 来源:发起人"),
            ));
        }
    }
    Ok(out)
}

/// 只留仓库列表里还在、且设成公开的项：私有是缺省值，不必存。
fn clean_repo_access(
    github: &GithubIntakeSettings,
    repos: &[String],
) -> BTreeMap<String, RepoAccess> {
    repos
        .iter()
        .filter(|repo| github.access_of(repo) == RepoAccess::Public)
        .map(|repo| (repo.clone(), RepoAccess::Public))
        .collect()
}

/// 规整并校验：去空白、去重、限条数、名单格式、仓库写成 owner/repo。
pub fn normalize(input: &IntakeSettings) -> IssueResult<IntakeSettings> {
    let repos = clean_list("仓库", &input.github.repos)?;
    if let Some(bad) = repos.iter().find(|r| {
        let mut parts = r.split('/');
        !(parts.next().is_some_and(|p| !p.is_empty())
            && parts.next().is_some_and(|p| !p.is_empty())
            && parts.next().is_none())
    }) {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("仓库「{bad}」要写成 owner/repo"),
        ));
    }
    let judge_model_key = input.judge_model_key.as_deref().map(str::trim);
    let judge_model_key = judge_model_key.filter(|k| !k.is_empty()).map(str::to_owned);
    if judge_model_key
        .as_ref()
        .is_some_and(|k| k.chars().count() > JUDGE_MODEL_KEY_MAX_CHARS)
    {
        return Err(IssueError::new(ISSUE_INVALID_INPUT, "研判模型标识过长"));
    }
    let account_key = input.github.account_key.trim();
    if account_key.chars().count() > GITHUB_ACCOUNT_KEY_MAX_CHARS {
        return Err(IssueError::new(ISSUE_INVALID_INPUT, "GitHub 账号标识过长"));
    }
    Ok(IntakeSettings {
        mode: input.mode,
        allowlist: clean_entries("白名单", &input.allowlist)?,
        bots: clean_entries("bot 名单", &input.bots)?,
        github: GithubIntakeSettings {
            enabled: input.github.enabled,
            login: input.github.login.trim().to_owned(),
            repo_access: clean_repo_access(&input.github, &repos),
            repos,
            account_key: account_key.to_owned(),
        },
        feishu: FeishuIntakeSettings {
            enabled: input.feishu.enabled,
            self_open_id: input.feishu.self_open_id.trim().to_owned(),
            chat_ids: clean_ordered_list("群", &input.feishu.chat_ids)?,
            account_id: input.feishu.account_id.trim().to_owned(),
        },
        team: TeamIntakeSettings::default(),
        judge_model_key,
        notify_watch: notify_watch::clean(&input.notify_watch)?,
        sources: source_settings::clean(&input.sources)?,
    })
}
