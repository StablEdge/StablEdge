//! `/storage migrate`、`/storage cleanup` 的预览，与 `/storage confirm`、`/storage cancel`。
//!
//! 预览只数不写；本端把要执行的那一次记成 [`Pending`]，`/storage confirm [文字]` 才发执行请求（总带
//! `confirm: true`）。要照抄的文字由宿主给、由宿主核对，本端只负责提示和转发。

use serde_json::{json, Value};

use super::app::INDENT;
use super::{
    bytes_label, cleanup_kind, items, joined, migrate_kind, num, pending, set_pending, str_of,
    Pending,
};
use crate::app::App;
use crate::i18n::t;
use crate::protocol::storage::{
    cleanup_kinds, codes, methods, migrate_kinds, old_dir_after, params,
};

/// 产出清单最多列几项。
const OUTPUT_ITEMS_SHOWN: usize = 10;

/// 迁移种类的名字（语言键）。
fn migrate_label(kind: &str) -> String {
    match kind {
        migrate_kinds::PLUGIN_DATA => t("tui:storage.migrate.kind.pluginData"),
        _ => t("tui:storage.migrate.kind.knowledgeBase"),
    }
}

fn confirm_text_of(reply: &Value) -> Option<String> {
    reply
        .get(params::CONFIRM_TEXT)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

impl App {
    pub(super) fn storage_migrate(&mut self, rest: &[String]) {
        let Some((kind, path)) = (match rest {
            [kind, path] => migrate_kind(kind).map(|kind| (kind, path.as_str())),
            _ => None,
        }) else {
            return self.flash(t("tui:storage.help.migrate"));
        };
        set_pending(None);
        let body = json!({ params::KIND: kind, params::PATH: path });
        match self.call(methods::STORAGE_LOCATIONS_MIGRATE_PREVIEW, body) {
            Ok(reply) => self.show_migrate_plan(kind, &reply),
            Err(error) => self.fail(&error),
        }
    }

    fn show_migrate_plan(&mut self, kind: &str, reply: &Value) {
        let plan = &reply["plan"];
        if plan.get("unchanged").and_then(Value::as_bool) == Some(true) {
            return self.notice(t!(
                "tui:storage.migrate.unchanged",
                path = str_of(plan, "to")
            ));
        }
        let from = str_of(plan, "from");
        self.notice(t!(
            "tui:storage.migrate.plan",
            what = migrate_label(kind),
            from = from,
            to = str_of(plan, "to"),
            size = bytes_label(num(plan, "source_bytes")),
            files = num(plan, "source_files"),
        ));
        match str_of(plan, "old_dir_after") {
            old_dir_after::BACKUP => {
                let line = t!("tui:storage.migrate.oldBackup", path = from);
                self.notice(format!("{INDENT}{line}"));
            }
            old_dir_after::DELETE => self.warn(t!("tui:storage.migrate.oldDelete", path = from)),
            _ => {}
        }
        let restart = items(plan, "plugins_to_restart");
        if !restart.is_empty() {
            let line = t!(
                "tui:storage.migrate.restart",
                count = restart.len(),
                ids = joined(plan, "plugins_to_restart"),
            );
            self.notice(format!("{INDENT}{line}"));
        }
        let running = items(plan, "running_thread_ids").len();
        if running > 0 {
            self.warn(t!("tui:storage.migrate.running", count = running));
        }
        let preview_id = str_of(reply, params::PREVIEW_ID);
        if preview_id.is_empty() {
            return;
        }
        let confirm_text = confirm_text_of(reply);
        match &confirm_text {
            Some(text) => self.warn(t!("tui:storage.confirm.typeText", text = text)),
            None => self.notice(t("tui:storage.confirm.hint")),
        }
        set_pending(Some(Pending::Migrate {
            preview_id: preview_id.to_owned(),
            confirm_text,
        }));
    }

    pub(super) fn storage_cleanup(&mut self, rest: &[String]) {
        let body = match rest {
            [] => json!({}),
            [word] => match cleanup_kind(word) {
                Some(kind) => json!({ params::KINDS: [kind] }),
                None => return self.flash(t("tui:storage.help.cleanup")),
            },
            _ => return self.flash(t("tui:storage.help.cleanup")),
        };
        set_pending(None);
        match self.call(methods::STORAGE_CLEANUP_PREVIEW, body) {
            Ok(reply) => self.show_cleanup(&reply),
            Err(error) => self.fail(&error),
        }
    }

    /// 显示清单；只有一类有东西可清时记成待确认，两类都有时请用户挑一类。
    fn show_cleanup(&mut self, reply: &Value) {
        let mut ready: Vec<(&'static str, String)> = Vec::new();
        if let Some(outputs) = reply.get(cleanup_kinds::OUTPUTS) {
            if let Some(text) = self.show_outputs(outputs) {
                ready.push((cleanup_kinds::OUTPUTS, text));
            }
        }
        if let Some(orphans) = reply.get(cleanup_kinds::SHADOW_ORPHANS) {
            if let Some(text) = self.show_orphans(orphans) {
                ready.push((cleanup_kinds::SHADOW_ORPHANS, text));
            }
        }
        match ready.as_slice() {
            // 两类各自已经说了「没有要清理的」。
            [] => {}
            [(kind, text)] => {
                self.warn(t!("tui:storage.confirm.typeText", text = text));
                set_pending(Some(Pending::Cleanup {
                    kind,
                    confirm_text: text.clone(),
                }));
            }
            _ => self.notice(t("tui:storage.cleanup.pickKind")),
        }
    }

    /// 过期产出清单；有可清的回要照抄的文字。
    fn show_outputs(&mut self, outputs: &Value) -> Option<String> {
        let days = num(outputs, "retention_days");
        let dirs = num(outputs, "dirs");
        if dirs == 0 {
            self.notice(t!("tui:storage.cleanup.outputsNone", days = days));
            return None;
        }
        self.notice(t!(
            "tui:storage.cleanup.outputs",
            dirs = dirs,
            files = num(outputs, "files"),
            size = bytes_label(num(outputs, "bytes")),
            days = days,
            date = str_of(outputs, "cutoff_date"),
        ));
        let listed = items(outputs, "items");
        for item in listed.iter().take(OUTPUT_ITEMS_SHOWN) {
            let line = t!(
                "tui:storage.cleanup.outputItem",
                thread = str_of(item, "thread_id"),
                date = str_of(item, "date"),
                files = num(item, "files"),
                size = bytes_label(num(item, "bytes")),
            );
            self.notice(format!("{INDENT}{line}"));
        }
        if listed.len() > OUTPUT_ITEMS_SHOWN {
            let more = listed.len() - OUTPUT_ITEMS_SHOWN;
            self.notice(format!(
                "{INDENT}{}",
                t!("tui:storage.cleanup.more", count = more)
            ));
        }
        confirm_text_of(outputs)
    }

    /// 无主影子仓库；有可清的回要照抄的文字。
    fn show_orphans(&mut self, orphans: &Value) -> Option<String> {
        let count = num(orphans, "count");
        if count == 0 {
            self.notice(t("tui:storage.cleanup.orphansNone"));
            return None;
        }
        self.notice(t!(
            "tui:storage.cleanup.orphans",
            count = count,
            size = bytes_label(num(orphans, "total_bytes")),
            failed = num(orphans, "failed_count"),
            gone = num(orphans, "gone_count"),
        ));
        confirm_text_of(orphans)
    }

    pub(super) fn storage_confirm(&mut self, rest: &[String]) {
        let Some(pending) = pending() else {
            return self.flash(t("tui:storage.confirm.nothing"));
        };
        let typed = rest.join(" ");
        let typed = typed.trim();
        let typed = match pending.confirm_text() {
            Some(expected) if typed.is_empty() => {
                return self.warn(t!("tui:storage.confirm.typeText", text = expected));
            }
            Some(_) => Some(typed),
            None => None,
        };
        let (method, body) = pending.request(typed);
        match self.call(method, body) {
            Ok(reply) => {
                set_pending(None);
                match pending {
                    Pending::Migrate { .. } => self.show_migrate_result(&reply),
                    Pending::Cleanup { kind, .. } => self.show_cleanup_result(kind, &reply),
                }
            }
            Err(error) => {
                // 预览过期或位置已变：这次作废，重新预览。照抄错了、有对话在跑等可以照提示改了再确认。
                if error.code == codes::MANAGE_STALE {
                    set_pending(None);
                }
                self.fail(&error);
            }
        }
    }

    pub(super) fn storage_cancel(&mut self) {
        set_pending(None);
        self.notice(t("tui:storage.confirm.cancelled"));
    }

    fn show_migrate_result(&mut self, result: &Value) {
        if result.get("unchanged").and_then(Value::as_bool) == Some(true) {
            return self.notice(t("tui:storage.migrate.nothingMoved"));
        }
        self.notice(t!(
            "tui:storage.migrate.done",
            files = num(result, "files_moved")
        ));
        let backup = str_of(result, "backup_path");
        if !backup.is_empty() {
            let line = t!("tui:storage.migrate.backup", path = backup);
            self.notice(format!("{INDENT}{line}"));
        }
        let left = str_of(result, "old_dir_left");
        if !left.is_empty() {
            self.warn(t!("tui:storage.migrate.oldLeft", path = left));
        }
        if !items(result, "plugins_not_restarted").is_empty() {
            let ids = joined(result, "plugins_not_restarted");
            self.warn(t!("tui:storage.migrate.notRestarted", ids = ids));
        }
    }

    fn show_cleanup_result(&mut self, kind: &str, result: &Value) {
        let failed = if kind == cleanup_kinds::OUTPUTS {
            self.notice(t!(
                "tui:storage.cleanup.outputsDone",
                dirs = num(result, "deleted_dirs"),
                files = num(result, "deleted_files"),
            ));
            num(result, "failed_dirs")
        } else {
            self.notice(t!(
                "tui:storage.cleanup.orphansDone",
                count = num(result, "removed"),
                size = bytes_label(num(result, "freed_bytes")),
            ));
            num(result, "failed")
        };
        if failed > 0 {
            self.warn(t!("tui:storage.cleanup.failed", count = failed));
        }
    }
}
