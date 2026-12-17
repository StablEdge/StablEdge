//! `/manage catalog [id] [确认词]`：推荐 CLI 目录的列表、安装计划（确认卡）与一键安装（方案 C 支10b）。
//!
//! 业务全在宿主（`cli.catalog.*`，同图形版能力页「推荐」区）：锁精确版本、复用安装模板与安装器
//! 白名单、全局安装锁、装完检查版本范围。这里只显示：
//!
//! 1. 不带 id：列出目录里的本机 CLI 条目；
//! 2. 带 id：拉计划，如实列出来源、锁定版本、要执行的程序与参数、风险码和保护措施，记下这次看到的
//!    `plan_hash`，提示加确认词再敲一次；
//! 3. 带 id 和确认词：带记下的 `plan_hash` 安装；宿主说计划变了（`PLAN_STALE`）就换成新计划重新确认。
//!    没看过计划就先给计划，不直接装。

use std::sync::Mutex;

use serde_json::{json, Value};

use crate::app::App;
use crate::doc::{is_confirm_word, split_args, CONFIRM_WORD};
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::cli_catalog::{codes, fields, methods, risks, view, CAPABILITY};

/// `/manage` 后面的子命令。
pub(super) const ARG_CATALOG: &str = "catalog";
const INDENT: &str = "  ";
const LIST_SEP: &str = ", ";
const ARG_SEP: &str = " ";

/// 风险码 → 文案键；不认识的码照原样列出。
const RISK_KEYS: [(&str, &str); 2] = [
    (
        risks::RUNS_INSTALL_SCRIPTS,
        "tui:cliCatalog.risk.runsInstallScripts",
    ),
    (
        risks::EXISTING_ENTRY_KEPT,
        "tui:cliCatalog.risk.existingEntryKept",
    ),
];

/// 最近一次给用户看过的计划：`(条目 id, plan_hash)`。只认这一条，看别的条目就换掉。
static SHOWN: Mutex<Option<(String, String)>> = Mutex::new(None);

fn remember(id: &str, hash: &str) {
    if let Ok(mut shown) = SHOWN.lock() {
        *shown = Some((id.to_owned(), hash.to_owned()));
    }
}

/// 看过的这一条的哈希（取出即作废：装一次要确认一次）。
fn take_shown(id: &str) -> Option<String> {
    let mut shown = SHOWN.lock().ok()?;
    match shown.take() {
        Some((seen, hash)) if seen == id => Some(hash),
        other => {
            *shown = other;
            None
        }
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str().map(str::to_owned))
        .collect()
}

/// 解析好的参数。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum CatalogArgs {
    List,
    Plan(String),
    Install(String),
}

/// `catalog` 后面的词：`[]`、`[id]`、`[id, 确认词]`；多给了为 `None`（提示用法）。
pub(super) fn parse(rest: &str) -> Option<CatalogArgs> {
    match split_args(rest).as_slice() {
        [] => Some(CatalogArgs::List),
        [id] => Some(CatalogArgs::Plan(id.clone())),
        [id, word] if is_confirm_word(word) => Some(CatalogArgs::Install(id.clone())),
        _ => None,
    }
}

/// 计划的确认卡（逐行）：来源、锁定版本、要执行的命令、追加的环境变量名、风险、保护措施、怎么确认。
pub(super) fn plan_lines(id: &str, plan: &Value) -> Vec<String> {
    let mut lines = vec![
        t!("tui:cliCatalog.plan.title", id = id),
        t!(
            "tui:cliCatalog.plan.source",
            source = text(plan, view::SOURCE),
            version = text(plan, view::VERSION)
        ),
    ];
    let mut command = vec![text(plan, view::COMMAND)];
    command.extend(strings(&plan[view::ARGS]));
    lines.push(t!(
        "tui:cliCatalog.plan.command",
        command = command.join(ARG_SEP)
    ));
    let env = strings(&plan[view::INSTALL_ENV_NAMES]);
    if !env.is_empty() {
        lines.push(t!("tui:cliCatalog.plan.env", names = env.join(LIST_SEP)));
    }
    let risk = strings(&plan[view::RISK]);
    if risk.is_empty() {
        lines.push(t("tui:cliCatalog.plan.noRisk"));
    }
    for code in risk {
        let label = RISK_KEYS
            .iter()
            .find(|(c, _)| *c == code)
            .map_or(code.clone(), |(_, key)| t(key));
        lines.push(t!("tui:cliCatalog.plan.risk", risk = label));
    }
    lines.push(t("tui:cliCatalog.plan.safeguards"));
    lines.push(t!(
        "tui:cliCatalog.plan.confirm",
        id = id,
        word = CONFIRM_WORD
    ));
    lines
}

impl App {
    /// `/manage catalog ...`（`manage_command` 分派过来）。
    pub(super) fn cli_catalog_command(&mut self, rest: &str) {
        if !self.host.lists(CAPABILITY) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        match parse(rest) {
            Some(CatalogArgs::List) => self.cli_catalog_list(),
            Some(CatalogArgs::Plan(id)) => self.cli_catalog_plan(&id),
            Some(CatalogArgs::Install(id)) => self.cli_catalog_install(&id),
            None => self.flash(t("tui:cliCatalog.usage")),
        }
    }

    fn cli_catalog_list(&mut self) {
        let reply = match self.call(methods::LIST, json!({})) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let entries = reply[fields::ENTRIES]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if entries.is_empty() {
            return self.notice(t("tui:cliCatalog.empty"));
        }
        self.notice(t!("tui:cliCatalog.header", count = entries.len()));
        for entry in &entries {
            let registered = text(entry, view::REGISTERED_NAME);
            let mut line = t!(
                "tui:cliCatalog.item",
                id = text(entry, view::ID),
                bin = text(entry, view::BIN),
                source = text(entry, view::SOURCE),
                package = text(entry, view::PACKAGE),
                version = text(entry, view::VERSION),
                supported = text(entry, view::SUPPORTED)
            );
            if !registered.is_empty() {
                line.push_str(&t!("tui:cliCatalog.registered", name = registered));
            }
            self.notice(format!("{INDENT}{line}"));
            let summary = text(entry, fields::SUMMARY);
            if !summary.is_empty() {
                self.notice(format!("{INDENT}{INDENT}{summary}"));
            }
        }
        self.notice(t("tui:cliCatalog.usage"));
    }

    /// 显示确认卡并记下哈希。
    fn cli_catalog_show(&mut self, id: &str, reply: &Value) {
        remember(id, &text(reply, fields::PLAN_HASH));
        for line in plan_lines(id, &reply[fields::PLAN]) {
            self.warn(line);
        }
    }

    fn cli_catalog_plan(&mut self, id: &str) {
        match self.call(methods::PLAN, json!({ fields::ID: id })) {
            Ok(reply) => self.cli_catalog_show(id, &reply),
            Err(error) => self.fail(&error),
        }
    }

    fn cli_catalog_install(&mut self, id: &str) {
        let Some(hash) = take_shown(id) else {
            // 没看过这一条的计划：先给计划，不直接装。
            self.flash(t("tui:cliCatalog.planFirst"));
            return self.cli_catalog_plan(id);
        };
        self.flash(t!("tui:cliCatalog.installing", id = id));
        let params = json!({ fields::ID: id, fields::PLAN_HASH: hash, fields::CONFIRM: true });
        match self.call(methods::INSTALL, params) {
            Ok(reply) => self.cli_catalog_installed(&reply),
            Err(error) => self.cli_catalog_failed(id, &error),
        }
    }

    fn cli_catalog_installed(&mut self, reply: &Value) {
        let name = text(&reply[fields::ENTRY], fields::NAME);
        let key = if reply[fields::INSTALLED].as_bool() == Some(true) {
            "tui:cliCatalog.installed"
        } else {
            "tui:cliCatalog.reused"
        };
        self.notice(t!(key, name = name));
    }

    /// 计划变了：换成宿主给的新计划重新确认；别的错误照常显示。
    fn cli_catalog_failed(&mut self, id: &str, error: &RemoteError) {
        if error.code != codes::PLAN_STALE {
            return self.fail(error);
        }
        self.warn(t("tui:cliCatalog.planStale"));
        self.cli_catalog_show(id, &error.extra);
    }
}

#[cfg(test)]
#[path = "cli_install_tests.rs"]
mod tests;
