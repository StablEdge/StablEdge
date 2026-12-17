//! 规则全文交给外部编辑器改（支8a 的 `external_editor`：让出终端、起 `$VISUAL` / `$EDITOR`、
//! 等它退出再接管，经 [`App::edit_text`]）。

use crate::app::App;
use crate::external_editor::EditOutcome;

/// 临时文件扩展名：规则文件都是 Markdown，编辑器据此选语法高亮。
const RULE_EXTENSION: &str = ".md";

/// 把 `text` 交给外部编辑器：`Ok(Some(全文))` 是改过的内容，`Ok(None)` 是一字未改，
/// `Err` 是给人看的说明（没找到编辑器、起不来、非零退出、临时文件读写失败）。
pub(super) fn edit_text(app: &mut App, text: &str) -> Result<Option<String>, String> {
    match app.edit_text(text, RULE_EXTENSION) {
        Ok(EditOutcome::Changed(content)) => Ok(Some(content)),
        Ok(EditOutcome::Unchanged) => Ok(None),
        Err(error) => Err(error.message()),
    }
}
