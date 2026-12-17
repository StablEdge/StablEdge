//! `/forge repo|mr|ci` 的执行：带仓库的平台联动（仓库根取自 `git.roots`，当前分支与提交取自
//! `git.status`，都是支10a 的方法）。建仓只拿远端地址，加远端、推送仍在 `/git` 里做。

use serde_json::{json, Value};

use super::app::account_label;
use super::model::text;
use super::{pick, Account, Sub};
use crate::app::App;
use crate::i18n::t;
use crate::protocol::forge::{dto, fields, methods, values};
use crate::protocol::git::methods as git_methods;

/// `git.status` 应答（`GitStatusResponse`，蛇形）里当前分支与当前提交的字段。
const STATUS_BRANCH: &str = "branch";
const STATUS_HEAD_COMMIT: &str = "head_commit";
/// 显示提交号时取的前几位。
const SHORT_COMMIT: usize = 8;
/// 列名字时的分隔。
const LIST_SEP: &str = ", ";

/// CI 汇总状态 → 文案键。
const CI_KEYS: [(&str, &str); 4] = [
    (values::CI_PENDING, "tui:forge.ci.pending"),
    (values::CI_SUCCESS, "tui:forge.ci.success"),
    (values::CI_FAILURE, "tui:forge.ci.failure"),
    (values::CI_NONE, "tui:forge.ci.none"),
];

/// 建仓的参数（[`Sub::Repo`] 拆出来的）。
#[derive(Default)]
pub(super) struct RepoArgs {
    pub name: String,
    pub account: Option<String>,
    pub namespace: Option<String>,
    pub visibility: Option<&'static str>,
    pub protocol: Option<&'static str>,
    pub existing: bool,
}

/// `Sub::Repo` 拆成发给宿主的那几个参数（`root` 另补）。
pub(super) fn sub_repo_params(sub: &Sub) -> RepoArgs {
    match sub {
        Sub::Repo {
            name,
            account,
            namespace,
            public,
            ssh,
            existing,
        } => RepoArgs {
            name: name.clone(),
            account: account.clone(),
            namespace: namespace.clone(),
            visibility: public.then_some(values::VISIBILITY_PUBLIC),
            protocol: ssh.then_some(values::PROTOCOL_SSH),
            existing: *existing,
        },
        _ => RepoArgs::default(),
    }
}

/// 合并请求的一行说明（编号、标题、目标分支、地址；草稿带标记）。
fn merge_request_line(mr: &Value) -> String {
    let mut line = t!(
        "tui:forge.mr.line",
        number = mr[dto::NUMBER].as_u64().unwrap_or_default(),
        title = text(mr, dto::TITLE),
        target = text(mr, dto::TARGET_BRANCH),
        url = text(mr, dto::URL)
    );
    if mr[dto::DRAFT].as_bool() == Some(true) {
        line.push_str(&t("tui:forge.mr.draft"));
    }
    line
}

fn short(commit: &str) -> &str {
    commit.get(..SHORT_COMMIT).unwrap_or(commit)
}

impl App {
    /// 建仓用哪个账号：给了就按序号 / 键 / 账号名挑；没给时只有一个账号就用它。
    fn forge_repo_account(&mut self, which: Option<&str>) -> Option<Account> {
        let accounts = self.forge_account_list()?;
        let hit = match which {
            Some(which) => pick(&accounts, which).cloned(),
            None if accounts.len() == 1 => accounts.first().cloned(),
            None if accounts.is_empty() => {
                self.flash(t("tui:forge.repo.noAccount"));
                return None;
            }
            None => {
                self.flash(t!("tui:forge.repo.pickAccount", count = accounts.len()));
                return None;
            }
        };
        if hit.is_none() {
            self.flash(t!(
                "tui:forge.account.notFound",
                which = which.unwrap_or_default()
            ));
        }
        hit
    }

    pub(super) fn forge_repo(&mut self, args: RepoArgs) {
        let Some(account) = self.forge_repo_account(args.account.as_deref()) else {
            return;
        };
        let Some(mut params) = self.forge_repo_params() else {
            return;
        };
        params[fields::ACCOUNT] = json!(account.key);
        params[fields::NAME] = json!(args.name);
        if let Some(namespace) = &args.namespace {
            params[fields::NAMESPACE] = json!(namespace);
        }
        if let Some(visibility) = args.visibility {
            params[fields::VISIBILITY] = json!(visibility);
        }
        if let Some(protocol) = args.protocol {
            params[fields::PROTOCOL] = json!(protocol);
        }
        if args.existing {
            params[fields::USE_EXISTING] = json!(true);
        }
        let repo = match self.call(methods::REPO_CREATE, params) {
            Ok(repo) => repo,
            Err(error) => return self.fail(&error),
        };
        let key = if repo[dto::CREATED].as_bool() == Some(true) {
            "tui:forge.repo.created"
        } else {
            "tui:forge.repo.existing"
        };
        let remote = text(&repo, dto::REMOTE_URL);
        self.notice(t!(
            key,
            path = text(&repo, dto::FULL_PATH),
            url = text(&repo, dto::WEB_URL),
            account = account_label(&account)
        ));
        self.notice(t!("tui:forge.repo.next", remote = remote));
    }

    /// 仓库参数加上 `git.status` 应答（取当前分支 / 提交）；失败时已提示。
    fn forge_repo_status(&mut self) -> Option<(Value, Value)> {
        let params = self.forge_repo_params()?;
        match self.call(git_methods::STATUS, params.clone()) {
            Ok(status) => Some((params, status)),
            Err(error) => {
                self.fail(&error);
                None
            }
        }
    }

    /// 仓库参数加上 `source`（当前分支）；游离 HEAD 时提示并返回 `None`。
    fn forge_branch_params(&mut self) -> Option<(Value, String)> {
        let (mut params, status) = self.forge_repo_status()?;
        let branch = text(&status, STATUS_BRANCH);
        if branch.is_empty() {
            self.flash(t("tui:forge.mr.noBranch"));
            return None;
        }
        params[fields::SOURCE] = json!(branch);
        Some((params, branch))
    }

    pub(super) fn forge_mr_find(&mut self) {
        let Some((params, branch)) = self.forge_branch_params() else {
            return;
        };
        let reply = match self.call(methods::MERGE_REQUEST_FIND, params) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let mr = &reply[fields::MERGE_REQUEST];
        if mr.is_null() {
            return self.notice(t!("tui:forge.mr.none", branch = branch));
        }
        self.notice(t!("tui:forge.mr.found", branch = branch));
        self.notice(merge_request_line(mr));
    }

    pub(super) fn forge_mr_create(&mut self, title: &str, target: Option<String>, draft: bool) {
        let Some((mut params, branch)) = self.forge_branch_params() else {
            return;
        };
        params[fields::TITLE] = json!(title);
        if let Some(target) = &target {
            params[fields::TARGET] = json!(target);
        }
        if draft {
            params[fields::DRAFT] = json!(true);
        }
        match self.call(methods::MERGE_REQUEST_CREATE, params) {
            Ok(mr) => {
                self.notice(t!("tui:forge.mr.created", branch = branch));
                self.notice(merge_request_line(&mr));
            }
            Err(error) => self.fail(&error),
        }
    }

    /// 不给提交号时查当前提交（`git.status` 的 `head_commit`）。
    pub(super) fn forge_ci(&mut self, commit: Option<String>) {
        let Some((mut params, status)) = self.forge_repo_status() else {
            return;
        };
        let commit = commit.unwrap_or_else(|| text(&status, STATUS_HEAD_COMMIT));
        if commit.is_empty() {
            return self.flash(t("tui:forge.ci.noCommit"));
        }
        params[fields::COMMIT] = json!(commit);
        let ci = match self.call(methods::CI_STATUS, params) {
            Ok(ci) => ci,
            Err(error) => return self.fail(&error),
        };
        if ci[dto::SUPPORTED].as_bool() == Some(false) {
            return self.notice(t("tui:forge.ci.unsupported"));
        }
        let state = text(&ci, dto::STATE);
        let key = CI_KEYS
            .iter()
            .find(|(s, _)| *s == state)
            .map_or("tui:forge.ci.none", |(_, key)| *key);
        self.notice(t!(key, commit = short(&commit)));
        let failed: Vec<&str> = ci[dto::FAILED_RUNS]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if !failed.is_empty() {
            self.warn(t!("tui:forge.ci.failedRuns", runs = failed.join(LIST_SEP)));
        }
        let url = text(&ci, dto::WEB_URL);
        if !url.is_empty() {
            self.notice(t!("tui:forge.ci.url", url = url));
        }
    }
}
