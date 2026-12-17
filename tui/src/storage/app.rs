//! `/storage` 的分派与只读、改设置的几项（占用、数据位置、保留天数、预算），以及 `/changelog`。
//! 迁移、清理与确认在 `changes.rs`。

use serde_json::{json, Value};

use super::{
    bytes_label, command_visible, num, parse_days, parse_size, str_of, sub_available, subs,
    CHANGELOG_COMMAND,
};
use crate::app::App;
use crate::doc::split_args;
use crate::i18n::t;
use crate::protocol::storage::{methods, params};

/// 列表、明细行的缩进。
pub(super) const INDENT: &str = "  ";
/// `/changelog` 列表最多列几条。
const CHANGELOG_LISTED: usize = 20;

/// 占用里各分项（不含知识库）：名字的语言键、字段名。七项相加就是总量。
const USAGE_ROWS: [(&str, &str); 7] = [
    (
        "tui:storage.usage.label.conversations",
        "conversations_bytes",
    ),
    ("tui:storage.usage.label.worktrees", "worktrees_bytes"),
    ("tui:storage.usage.label.database", "database_bytes"),
    ("tui:storage.usage.label.cache", "cache_bytes"),
    ("tui:storage.usage.label.plugins", "plugin_bytes"),
    ("tui:storage.usage.label.aiRuntime", "ai_runtime_bytes"),
    ("tui:storage.usage.label.other", "other_bytes"),
];

/// 数据位置的各行：名字的语言键、字段名。
const LOCATION_ROWS: [(&str, &str); 4] = [
    ("tui:storage.locations.label.userRoot", "user_root"),
    (
        "tui:storage.locations.label.conversations",
        "conversations_dir",
    ),
    (
        "tui:storage.locations.label.knowledgeBase",
        "knowledge_base_path",
    ),
    ("tui:storage.locations.label.pluginData", "plugin_data_path"),
];

/// Unix 秒 → 本地日期 `2025-11-24`；为 0 或认不出时为空。
pub(super) fn date_label(secs: u64) -> String {
    use chrono::TimeZone;
    let Ok(secs) = i64::try_from(secs) else {
        return String::new();
    };
    if secs == 0 {
        return String::new();
    }
    chrono::Local
        .timestamp_opt(secs, 0)
        .single()
        .map(|at| at.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

/// 用户写的版本号：去掉开头的 `v`（`/changelog v1.2.3` 也认）。
pub(super) fn version_arg(raw: &str) -> &str {
    raw.strip_prefix(['v', 'V']).unwrap_or(raw)
}

impl App {
    /// `/storage`、`/changelog`（`commands::run_command` 分派过来）。宿主没列能力时只提示升级。
    pub fn storage_command(&mut self, name: &str, args: &str) {
        if command_visible(name) != Some(true) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let words = split_args(args);
        if name == CHANGELOG_COMMAND {
            return self.changelog_command(&words);
        }
        let (sub, rest) = match words.split_first() {
            Some((sub, rest)) => (sub.as_str(), rest),
            None => (subs::USAGE, &[][..]),
        };
        if !sub_available(sub) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        match sub {
            subs::USAGE => self.storage_usage(),
            subs::LOCATIONS => self.storage_locations(),
            subs::MIGRATE => self.storage_migrate(rest),
            subs::CLEANUP => self.storage_cleanup(rest),
            subs::CONFIRM => self.storage_confirm(rest),
            subs::CANCEL => self.storage_cancel(),
            subs::RETENTION => self.storage_retention(rest),
            subs::BUDGET => self.storage_budget(rest),
            _ => self.flash(t("tui:storage.help.all")),
        }
    }

    fn storage_usage(&mut self) {
        match self.call(methods::STORAGE_USAGE, json!({})) {
            Ok(reply) => self.show_usage(&reply),
            Err(error) => self.fail(&error),
        }
    }

    fn show_usage(&mut self, usage: &Value) {
        self.notice(t!(
            "tui:storage.usage.total",
            size = bytes_label(num(usage, "total_bytes")),
            files = num(usage, "file_count"),
            threads = num(usage, "conversations_count"),
        ));
        for (label, field) in USAGE_ROWS {
            let line = t!(
                "tui:storage.usage.item",
                label = t(label),
                size = bytes_label(num(usage, field)),
            );
            self.notice(format!("{INDENT}{line}"));
        }
        let git = num(usage, "worktrees_git_bytes");
        if git > 0 {
            let line = t!("tui:storage.usage.worktreesGit", size = bytes_label(git));
            self.notice(format!("{INDENT}{line}"));
        }
        self.notice(t!(
            "tui:storage.usage.knowledgeBase",
            size = bytes_label(num(usage, "knowledge_base_bytes")),
            path = str_of(usage, "knowledge_base_path"),
        ));
        let skipped = num(usage, "skipped_entries");
        if skipped > 0 {
            self.warn(t!("tui:storage.usage.skipped", count = skipped));
        }
        self.notice(t!(
            "tui:storage.usage.settings",
            days = num(usage, params::OUTPUT_RETENTION_DAYS),
            budget = bytes_label(num(usage, params::AI_RUNTIME_BUDGET_BYTES)),
        ));
        self.notice(t("tui:storage.usage.hint"));
    }

    fn storage_locations(&mut self) {
        match self.call(methods::STORAGE_LOCATIONS_GET, json!({})) {
            Ok(reply) => self.show_locations(&reply),
            Err(error) => self.fail(&error),
        }
    }

    fn show_locations(&mut self, locations: &Value) {
        self.notice(t("tui:storage.locations.header"));
        for (label, field) in LOCATION_ROWS {
            let mut line = t!(
                "tui:storage.locations.item",
                label = t(label),
                path = str_of(locations, field),
            );
            let is_default = locations
                .get("plugin_data_default")
                .and_then(Value::as_bool);
            if field == "plugin_data_path" && is_default == Some(true) {
                line.push_str(&t("tui:storage.locations.defaultMark"));
            }
            self.notice(format!("{INDENT}{line}"));
        }
        self.notice(t("tui:storage.locations.hint"));
    }

    fn storage_retention(&mut self, rest: &[String]) {
        let Some(days) = (match rest {
            [days] => parse_days(days),
            _ => None,
        }) else {
            return self.flash(t("tui:storage.help.retention"));
        };
        let body = json!({ params::OUTPUT_RETENTION_DAYS: days });
        match self.call(methods::STORAGE_BUDGET_SET, body) {
            Ok(saved) => self.notice(t!(
                "tui:storage.retention.saved",
                days = num(&saved, params::OUTPUT_RETENTION_DAYS),
            )),
            Err(error) => self.fail(&error),
        }
    }

    fn storage_budget(&mut self, rest: &[String]) {
        let Some(bytes) = (match rest {
            [size] => parse_size(size),
            _ => None,
        }) else {
            return self.flash(t("tui:storage.help.budget"));
        };
        let body = json!({ params::AI_RUNTIME_BUDGET_BYTES: bytes });
        match self.call(methods::STORAGE_BUDGET_SET, body) {
            Ok(saved) => self.notice(t!(
                "tui:storage.budget.saved",
                size = bytes_label(num(&saved, params::AI_RUNTIME_BUDGET_BYTES)),
            )),
            Err(error) => self.fail(&error),
        }
    }

    /// `/changelog`：不带版本列出全部（标出正在用的版本）并显示最新一条；带版本只显示那一条。
    fn changelog_command(&mut self, words: &[String]) {
        match words {
            [] => self.changelog_list(),
            [version] => self.changelog_show(Some(version_arg(version))),
            _ => self.flash(t("tui:changelog.usage")),
        }
    }

    fn changelog_list(&mut self) {
        let reply = match self.call(methods::CHANGELOG_LIST, json!({})) {
            Ok(reply) => reply,
            Err(error) => return self.fail(&error),
        };
        let entries = super::items(&reply, "items");
        if entries.is_empty() {
            return self.notice(t("tui:changelog.empty"));
        }
        let current = str_of(&reply, "current");
        self.notice(t!(
            "tui:changelog.header",
            count = entries.len(),
            current = current
        ));
        for entry in entries.iter().take(CHANGELOG_LISTED) {
            let version = str_of(entry, params::VERSION);
            let mut line = t!(
                "tui:changelog.item",
                version = version,
                date = date_label(num(entry, "updated_at")),
            );
            if version == current {
                line.push_str(&t("tui:changelog.currentMark"));
            }
            self.notice(format!("{INDENT}{line}"));
        }
        if entries.len() > CHANGELOG_LISTED {
            let more = entries.len() - CHANGELOG_LISTED;
            self.notice(format!(
                "{INDENT}{}",
                t!("tui:changelog.more", count = more)
            ));
        }
        self.changelog_show(None);
    }

    fn changelog_show(&mut self, version: Option<&str>) {
        let body = match version {
            Some(version) => json!({ params::VERSION: version }),
            None => json!({}),
        };
        match self.call(methods::CHANGELOG_GET, body) {
            Ok(entry) => {
                self.notice(t!(
                    "tui:changelog.title",
                    version = str_of(&entry, params::VERSION),
                    date = date_label(num(&entry, "updated_at")),
                ));
                self.notice(str_of(&entry, "body").trim().to_owned());
            }
            Err(error) => self.fail(&error),
        }
    }
}
