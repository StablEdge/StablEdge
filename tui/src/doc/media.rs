//! `/media` 的执行：另存副本、转写音视频，以及转写结束的推送。

use serde_json::Value;

use super::{items, num, str_of, subs, transcribe_params};
use crate::app::App;
use crate::i18n::t;
use crate::protocol::doc::{methods, stages};

/// 转写结果直接显示时最多几个字（超长的宿主已存成文件，这里只是兜底）。
const SHOWN_CHARS: usize = 2000;
const ELLIPSIS: char = '…';

/// 截到 [`SHOWN_CHARS`] 个字，被截断时末尾加 `…`。
pub(super) fn clip(text: &str) -> String {
    let mut shown: String = text.chars().take(SHOWN_CHARS).collect();
    if text.chars().nth(SHOWN_CHARS).is_some() {
        shown.push(ELLIPSIS);
    }
    shown
}

impl App {
    /// `/media copy <源文件> <目标路径>`、`/media transcribe <文件> [选项…]`。
    pub(super) fn media_command(&mut self, words: &[String]) {
        match words {
            [sub, src, dest] if sub == subs::COPY => self.media_copy(src, dest),
            [sub, path, options @ ..] if sub == subs::TRANSCRIBE => {
                self.media_transcribe(path, options);
            }
            _ => self.flash(t("tui:media.usage")),
        }
    }

    fn media_copy(&mut self, src: &str, dest: &str) {
        let params = serde_json::json!({ "src": src, "dest": dest });
        match self.call(methods::MEDIA_SAVE_COPY, params) {
            Ok(done) => self.notice(t!("tui:media.copied", path = str_of(&done, "path"))),
            Err(error) => self.fail(&error),
        }
    }

    fn media_transcribe(&mut self, path: &str, options: &[String]) {
        // 转写按对话的工作目录和访问范围走，导出文件也写进这条对话：没进对话时先提示。
        let Some(thread_id) = self.thread.as_ref().map(|thread| thread.id.clone()) else {
            return self.flash(t("tui:chat.noThread"));
        };
        let Some(mut params) = transcribe_params(path, options) else {
            return self.flash(t("tui:media.usage"));
        };
        params["thread_id"] = Value::from(thread_id);
        match self.call(methods::MEDIA_TRANSCRIBE, params) {
            Ok(_) => self.notice(t!("tui:media.transcribe.started", path = path)),
            Err(error) => self.fail(&error),
        }
    }

    /// `media.transcribe_progress`（`app::turn` 的推送分派过来）。
    pub(crate) fn on_transcribe_progress(&mut self, data: &Value) {
        match str_of(data, "stage") {
            stages::DONE => self.transcribe_done(&data["result"]),
            stages::FAILED => {
                self.warn(t!(
                    "tui:media.transcribe.failed",
                    message = str_of(data, "message")
                ));
                if data.get("retryable").and_then(Value::as_bool) == Some(true) {
                    self.flash(t("tui:media.transcribe.retry"));
                }
            }
            _ => {}
        }
    }

    fn transcribe_done(&mut self, result: &Value) {
        let seconds = result
            .get("duration_seconds")
            .and_then(Value::as_f64)
            .unwrap_or_default();
        self.notice(t!(
            "tui:media.transcribe.done",
            chars = num(result, "chars"),
            seconds = format!("{seconds:.0}"),
        ));
        // 短的回全文 `text`；超长的宿主存成文件（`saved_to`），只回开头 `preview`。
        let saved_to = str_of(result, "saved_to");
        let text = match str_of(result, "text") {
            "" => str_of(result, "preview"),
            full => full,
        };
        if !text.is_empty() {
            self.notice(clip(text));
        }
        if !saved_to.is_empty() {
            self.notice(t!("tui:media.transcribe.savedTo", path = saved_to));
        }
        for export in items(result, "exports") {
            self.notice(t!(
                "tui:media.transcribe.export",
                format = str_of(export, "format"),
                path = str_of(export, "path"),
            ));
        }
    }
}
