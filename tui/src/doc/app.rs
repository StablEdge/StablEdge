//! `/doc` 的执行：解析子命令、调桥、显示结果（`/media` 在 `media.rs`）。

use serde_json::{json, Value};

use super::{
    command_visible, find_query, hit_label, is_confirm_word, items, listed, listed_version, num,
    range_row, restore_available, set_listed, size_label, split_args, str_of, subs, MEDIA_COMMAND,
};
use crate::app::App;
use crate::i18n::t;
use crate::protocol::doc::{kinds, methods, APP_SYSTEM, PARAM_CONFIRM};

/// `/doc find` 最多列几处。
const FIND_LIMIT: u64 = 50;
/// 预览、列表行的缩进。
const INDENT: &str = "  ";
/// 一页演示文稿里几条文字之间的分隔。
const TEXT_SEPARATOR: &str = " / ";

impl App {
    /// `/doc`、`/media`（`commands::run_command` 分派过来）。宿主没列能力时只提示升级。
    pub fn doc_command(&mut self, name: &str, args: &str) {
        if command_visible(name) != Some(true) {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let words = split_args(args);
        if name == MEDIA_COMMAND {
            return self.media_command(&words);
        }
        let Some((sub, rest)) = words.split_first() else {
            return self.flash(t("tui:doc.usage.all"));
        };
        match sub.as_str() {
            subs::VERSIONS => self.doc_versions(rest),
            subs::RESTORE => self.doc_restore(rest),
            subs::INSPECT => self.doc_inspect(rest),
            subs::READ => self.doc_read(rest),
            subs::FIND => self.doc_find(rest),
            subs::OPEN => self.doc_open(rest),
            subs::EDIT => self.notice(t("tui:doc.editHint")),
            _ => self.flash(t("tui:doc.usage.all")),
        }
    }

    /// 只带一个 `<文件>` 的子命令：取出路径，个数不对时提示用法。
    fn one_path<'a>(&mut self, sub: &str, rest: &'a [String]) -> Option<&'a str> {
        match rest {
            [path] => Some(path.as_str()),
            _ => {
                self.flash(t!("tui:doc.usage.path", sub = sub));
                None
            }
        }
    }

    /// 有当前对话时带上它的 id（按这条对话的访问范围校验路径）。
    fn with_thread(&self, mut params: Value) -> Value {
        if let Some(thread) = &self.thread {
            params["thread_id"] = Value::from(thread.id.as_str());
        }
        params
    }

    fn doc_versions(&mut self, rest: &[String]) {
        let Some(path) = self.one_path(subs::VERSIONS, rest) else {
            return;
        };
        // 不带对话 id：列同一文件在所有作用域下的版本（同编辑器版本面板）。
        match self.call(methods::OFFICE_VERSIONS_LIST, json!({ "path": path })) {
            Ok(reply) => self.show_versions(path, &reply),
            Err(error) => self.fail(&error),
        }
    }

    fn show_versions(&mut self, path: &str, reply: &Value) {
        let mut listed = Vec::new();
        let mut lines = Vec::new();
        for record in items(reply, "items") {
            let Some(mut version) = listed_version(record) else {
                continue;
            };
            if version.path.is_empty() {
                version.path = path.to_owned();
            }
            let label = [str_of(record, "actionName"), str_of(record, "toolName")]
                .into_iter()
                .find(|label| !label.is_empty())
                .unwrap_or_default();
            lines.push(t!(
                "tui:doc.versions.item",
                n = listed.len() + 1,
                time = version.time,
                label = label,
                size = size_label(num(record, "byteSize")),
            ));
            listed.push(version);
        }
        if listed.is_empty() {
            set_listed(Vec::new());
            return self.notice(t!("tui:doc.versions.empty", path = path));
        }
        self.notice(t!(
            "tui:doc.versions.header",
            path = path,
            count = listed.len()
        ));
        for line in lines {
            self.notice(format!("{INDENT}{line}"));
        }
        set_listed(listed);
    }

    fn doc_restore(&mut self, rest: &[String]) {
        if !restore_available() {
            return self.flash(t("tui:threads.needUpgrade"));
        }
        let (n, confirmed) = match rest {
            [n] => (n.as_str(), false),
            [n, word] if is_confirm_word(word) => (n.as_str(), true),
            _ => return self.flash(t("tui:doc.usage.restore")),
        };
        let Some(version) = n.parse::<usize>().ok().and_then(listed) else {
            return self.flash(t("tui:doc.restore.needList"));
        };
        if !confirmed {
            let hint = t!(
                "tui:doc.restore.confirm",
                n = n,
                time = version.time,
                path = version.path,
            );
            return self.warn(hint);
        }
        let mut params = json!({
            "path": version.path,
            "thread_id": version.thread_id,
            "version_id": version.version_id,
        });
        params[PARAM_CONFIRM] = Value::Bool(true);
        match self.call(methods::OFFICE_VERSIONS_RESTORE, params) {
            Ok(_) => {
                // 恢复前的内容另记了一份版本，序号都变了：要再恢复就重新列。
                set_listed(Vec::new());
                self.notice(t!("tui:doc.restore.done", path = version.path));
            }
            Err(error) => self.fail(&error),
        }
    }

    fn doc_inspect(&mut self, rest: &[String]) {
        let Some(path) = self.one_path(subs::INSPECT, rest) else {
            return;
        };
        let params = self.with_thread(json!({ "path": path }));
        match self.call(methods::OFFICE_INSPECT, params) {
            Ok(summary) => self.show_summary(path, &summary),
            Err(error) => self.fail(&error),
        }
    }

    fn show_summary(&mut self, path: &str, summary: &Value) {
        match str_of(summary, "kind") {
            kinds::DOCX => {
                self.notice(t!(
                    "tui:doc.inspect.docx",
                    path = path,
                    paragraphs = num(summary, "paragraphs"),
                    tables = num(summary, "tables"),
                    images = num(summary, "images"),
                    comments = num(summary, "comments"),
                ));
                for line in items(summary, "preview").iter().filter_map(Value::as_str) {
                    self.notice(format!("{INDENT}{line}"));
                }
            }
            kinds::XLSX => {
                let sheets = items(summary, "sheets");
                self.notice(t!(
                    "tui:doc.inspect.xlsx",
                    path = path,
                    count = sheets.len()
                ));
                for sheet in sheets {
                    let line = t!(
                        "tui:doc.inspect.sheet",
                        name = str_of(sheet, "name"),
                        rows = num(sheet, "rows"),
                        cols = num(sheet, "cols"),
                    );
                    self.notice(format!("{INDENT}{line}"));
                }
            }
            kinds::PPTX => {
                self.notice(t!(
                    "tui:doc.inspect.pptx",
                    path = path,
                    slides = num(summary, "slides"),
                ));
                for slide in items(summary, "preview") {
                    let texts: Vec<&str> = items(slide, "texts")
                        .iter()
                        .filter_map(Value::as_str)
                        .collect();
                    let line = t!(
                        "tui:doc.inspect.slide",
                        index = num(slide, "index") + 1,
                        text = texts.join(TEXT_SEPARATOR),
                    );
                    self.notice(format!("{INDENT}{line}"));
                }
            }
            _ => {}
        }
    }

    fn doc_read(&mut self, rest: &[String]) {
        let (path, range, sheet) = match rest {
            [path, range] => (path, range, None),
            [path, range, sheet] => (path, range, Some(sheet)),
            _ => return self.flash(t("tui:doc.usage.read")),
        };
        let mut params = self.with_thread(json!({ "path": path, "range": range }));
        if let Some(sheet) = sheet {
            params["sheet"] = Value::from(sheet.as_str());
        }
        match self.call(methods::OFFICE_XLSX_READ_RANGE, params) {
            Ok(block) => self.show_range(&block),
            Err(error) => self.fail(&error),
        }
    }

    fn show_range(&mut self, block: &Value) {
        let rows = items(block, "rows");
        self.notice(t!(
            "tui:doc.read.header",
            sheet = str_of(block, "sheetName"),
            range = str_of(block, "range"),
            rows = rows.len(),
        ));
        if rows.is_empty() {
            return self.notice(t("tui:doc.read.empty"));
        }
        for row in rows {
            self.notice(format!("{INDENT}{}", range_row(row)));
        }
        if block.get("truncated").and_then(Value::as_bool) == Some(true) {
            self.warn(t("tui:doc.read.truncated"));
        }
    }

    fn doc_find(&mut self, rest: &[String]) {
        let Some((path, words)) = rest.split_first().filter(|(_, words)| !words.is_empty()) else {
            return self.flash(t("tui:doc.usage.find"));
        };
        let needle = words.join(" ");
        let params = json!({ "path": path, "query": find_query(&needle, FIND_LIMIT) });
        match self.call(methods::OFFICE_XLSX_QUERY, params) {
            Ok(reply) => self.show_hits(&needle, &reply),
            Err(error) => self.fail(&error),
        }
    }

    fn show_hits(&mut self, needle: &str, reply: &Value) {
        let result = &reply["result"];
        let hits = items(result, "hits");
        if hits.is_empty() {
            return self.notice(t!("tui:doc.find.none", text = needle));
        }
        self.notice(t!(
            "tui:doc.find.header",
            total = num(result, "total"),
            text = needle,
        ));
        let sheets = items(reply, "sheets");
        for hit in hits {
            self.notice(format!("{INDENT}{}", hit_label(hit, sheets)));
        }
        if result.get("truncated").and_then(Value::as_bool) == Some(true) {
            self.warn(t!("tui:doc.find.truncated", count = hits.len()));
        }
    }

    fn doc_open(&mut self, rest: &[String]) {
        let Some(path) = self.one_path(subs::OPEN, rest) else {
            return;
        };
        match self.call(methods::OFFICE_OPEN_EXTERNAL, json!({ "path": path })) {
            Ok(reply) => {
                let app = &reply["app"];
                let text = match str_of(app, "id") {
                    APP_SYSTEM | "" => t!("tui:doc.openedDefault", path = path),
                    _ => t!("tui:doc.opened", path = path, app = str_of(app, "label")),
                };
                self.notice(text);
            }
            Err(error) => self.fail(&error),
        }
    }
}
