//! `/forge` 的执行：解析子命令、调桥、显示结果（解析与应答形状在 [`super`] / [`super::model`]）。

use serde_json::{json, Value};

use super::model::text;
use super::platform_app::sub_repo_params;
use super::{
    command_visible, import_error_key, parse, parse_accounts, parse_importers, pick, Account, Sub,
};
use crate::app::App;
use crate::doc::{split_args, CONFIRM_WORD};
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::forge::{capabilities, codes, dto, fields, methods};
use crate::protocol::git::{fields as git_fields, methods as git_methods};

/// 列表行的缩进。
const INDENT: &str = "  ";
/// 列名字时的分隔。
const LIST_SEP: &str = ", ";

/// 账号的一行说明：`github.com · alice（ghp_****）`，失效 / 核对不了时带标记。
pub(super) fn account_label(account: &Account) -> String {
    let mut label = t!(
        "tui:forge.account.label",
        platform = account.platform,
        host = account.host,
        login = account.login,
        mask = account.token_mask
    );
    if account.reauth_required {
        label.push_str(&t("tui:forge.account.reauth"));
    } else if account.cli_check_issue {
        label.push_str(&t("tui:forge.account.cliCheck"));
    }
    label
}

impl App {
    /// `/forge`（`commands::run_command` 分派过来）。宿主没列能力时只提示升级（`/forge login` 除外，它看自己的能力）。
    pub fn forge_command(&mut self, _name: &str, args: &str) {
        let sub = match parse(&split_args(args)) {
            Ok(sub) => sub,
            Err(usage) => return self.flash(t(usage)),
        };
        if let Sub::Login(host) = &sub {
            return self.forge_login(host);
        }
        if command_visible(super::COMMAND) != Some(true) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let needs = match sub {
            Sub::Importers | Sub::Import { .. } => capabilities::ONBOARD,
            Sub::Namespaces { .. } | Sub::Repo { .. } | Sub::MrFind | Sub::MrCreate { .. } => {
                capabilities::PLATFORM
            }
            Sub::Ci { .. } => capabilities::PLATFORM,
            _ => capabilities::ACCOUNTS,
        };
        if !self.host.lists(needs) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        match sub {
            Sub::Accounts => self.forge_accounts(),
            Sub::Login(_) => {}
            Sub::Importers => self.forge_importers(),
            Sub::Import {
                platform,
                host,
                reference,
                insecure,
                confirmed,
            } => self.forge_import(&platform, host, reference, insecure, confirmed),
            Sub::Remove { which, confirmed } => self.forge_remove(&which, confirmed),
            Sub::Namespaces { account } => self.forge_namespaces(account),
            Sub::Repo { .. } => self.forge_repo(sub_repo_params(&sub)),
            Sub::MrFind => self.forge_mr_find(),
            Sub::MrCreate {
                title,
                target,
                draft,
            } => self.forge_mr_create(&title, target, draft),
            Sub::Ci { commit } => self.forge_ci(commit),
        }
    }

    /// 拉账号列表；失败时已提示，返回 `None`。
    pub(super) fn forge_account_list(&mut self) -> Option<Vec<Account>> {
        match self.call(methods::ACCOUNT_LIST, json!({})) {
            Ok(reply) => Some(parse_accounts(&reply)),
            Err(error) => {
                self.fail(&error);
                None
            }
        }
    }

    fn forge_accounts(&mut self) {
        let Some(accounts) = self.forge_account_list() else {
            return;
        };
        if accounts.is_empty() {
            return self.notice(t("tui:forge.accounts.empty"));
        }
        self.notice(t!("tui:forge.accounts.header", count = accounts.len()));
        for (i, account) in accounts.iter().enumerate() {
            self.notice(format!("{INDENT}{}. {}", i + 1, account_label(account)));
        }
    }

    fn forge_remove(&mut self, which: &str, confirmed: bool) {
        let Some(accounts) = self.forge_account_list() else {
            return;
        };
        let Some(account) = pick(&accounts, which).cloned() else {
            return self.flash(t!("tui:forge.account.notFound", which = which));
        };
        let prompt = t!(
            "tui:forge.remove.confirm",
            account = account_label(&account),
            which = which,
            word = CONFIRM_WORD
        );
        if !confirmed {
            return self.warn(prompt);
        }
        let params = json!({ fields::KEY: account.key, fields::CONFIRM: true });
        match self.call(methods::ACCOUNT_REMOVE, params) {
            Ok(reply) => self.notice(t!(
                "tui:forge.remove.done",
                account = account_label(&account),
                left = parse_accounts(&reply).len()
            )),
            // 宿主仍要确认（不该发生：已带 `confirm`）时照样只提示，不重发。
            Err(error) if is_confirm_required(&error) => self.warn(prompt),
            Err(error) => self.fail(&error),
        }
    }

    fn forge_importers(&mut self) {
        let reply = match self.call(methods::ONBOARD_IMPORTERS, json!({})) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let importers = parse_importers(&reply);
        if importers.is_empty() {
            return self.notice(t("tui:forge.onboard.cliImport.none"));
        }
        self.notice(t("tui:forge.onboard.cliImport.header"));
        for i in importers {
            self.notice(format!(
                "{INDENT}{}",
                t!(
                    "tui:forge.onboard.cliImport.item",
                    platform = i.platform,
                    name = i.display_name,
                    program = i.program,
                    host = i.default_host,
                    params = i.params.join(LIST_SEP)
                )
            ));
        }
        self.notice(t("tui:forge.usage.import"));
    }

    fn forge_import(
        &mut self,
        platform: &str,
        host: Option<String>,
        reference: bool,
        insecure: bool,
        confirmed: bool,
    ) {
        // 明文 http 要二次确认：先说清楚风险，带确认词再敲一次才发。
        if insecure && !confirmed {
            return self.warn(t!(
                "tui:forge.onboard.cliImport.insecureConfirm",
                host = host.as_deref().unwrap_or_default(),
                word = CONFIRM_WORD
            ));
        }
        let mut params = json!({ fields::PLATFORM: platform });
        if let Some(host) = &host {
            params[fields::HOST] = json!(host);
        }
        if reference {
            params[fields::REFERENCE] = json!(true);
        }
        if insecure {
            params[fields::ALLOW_INSECURE_HTTP] = json!(true);
            params[fields::CONFIRM] = json!(true);
        }
        self.flash(t("tui:forge.onboard.cliImport.running"));
        match self.call(methods::ONBOARD_CLI_IMPORT, params) {
            Ok(reply) => self.forge_connected(&reply[fields::ACCOUNT]),
            Err(error) => self.forge_import_failed(&error),
        }
    }

    fn forge_connected(&mut self, account: &Value) {
        let Some(account) = Account::parse(account) else {
            return self.notice(t("tui:forge.onboard.cliImport.done"));
        };
        self.notice(t!(
            "tui:forgeToken.connected",
            login = account.login,
            host = account.host,
            mask = account.token_mask
        ));
        if !account.missing_scopes.is_empty() {
            self.warn(t!(
                "tui:forgeToken.missingScopes",
                scopes = account.missing_scopes.join(LIST_SEP)
            ));
        }
    }

    fn forge_import_failed(&mut self, error: &RemoteError) {
        let reason = text(&error.extra, fields::REASON);
        match import_error_key(&reason) {
            Some(key) => {
                let name = text(&error.extra, fields::DISPLAY_NAME);
                self.warn(t!(key, name = name));
            }
            None => self.fail(error),
        }
    }

    /// 当前对话所在项目的 uuid（项目表里同名的只有一个时）；拿不准就不给，宿主按记住的当前项目算。
    fn forge_workspace(&self) -> Option<String> {
        let name = self.thread.as_ref()?.workspace.as_ref()?;
        let mut hits = self.workspaces.iter().filter(|(_, n)| n == name);
        let (uuid, _) = hits.next()?;
        hits.next().is_none().then(|| uuid.clone())
    }

    /// 带仓库的方法的公共参数 `{root, workspace?}`：仓库根取这个项目的第一个根（`git.roots`）。
    pub(super) fn forge_repo_params(&mut self) -> Option<Value> {
        let mut params = json!({});
        if let Some(uuid) = self.forge_workspace() {
            params[fields::WORKSPACE] = json!(uuid);
        }
        let reply = match self.call(git_methods::ROOTS, params.clone()) {
            Ok(reply) => reply,
            Err(error) => {
                self.fail(&error);
                return None;
            }
        };
        let Some(root) = reply[git_fields::ROOTS][0].as_str() else {
            self.flash(t("tui:forge.repo.noRoot"));
            return None;
        };
        params[fields::ROOT] = json!(root);
        Some(params)
    }

    fn forge_namespaces(&mut self, account: Option<String>) {
        let params = match account {
            Some(which) => {
                let Some(accounts) = self.forge_account_list() else {
                    return;
                };
                let Some(hit) = pick(&accounts, &which) else {
                    return self.flash(t!("tui:forge.account.notFound", which = which));
                };
                json!({ fields::ACCOUNT: hit.key })
            }
            None => match self.forge_repo_params() {
                Some(params) => params,
                None => return,
            },
        };
        let reply = match self.call(methods::NAMESPACES, params) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let list = reply[fields::NAMESPACES]
            .as_array()
            .cloned()
            .unwrap_or_default();
        self.notice(t!("tui:forge.namespaces.header", count = list.len()));
        for ns in list {
            self.notice(format!(
                "{INDENT}{} · {} ({})",
                text(&ns, dto::PATH),
                text(&ns, dto::DISPLAY_NAME),
                text(&ns, dto::KIND)
            ));
        }
    }
}

/// 确认码：宿主要 `confirm: true`（客户端已先问过，正常到不了这里）。
fn is_confirm_required(error: &RemoteError) -> bool {
    error.code == codes::CONFIRM_REQUIRED
}
