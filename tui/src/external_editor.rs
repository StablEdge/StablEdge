//! 用外部编辑器（`$VISUAL`，没有再看 `$EDITOR`）编辑一段文字：写进系统临时目录里的一个文件，
//! 前台起编辑器，等它退出后读回来，临时文件用完就删。项目规则、提示词补充这类长文本在终端
//! 输入框里不好改，交给用户自己的编辑器。
//!
//! 编辑器只从环境变量来，不按平台猜默认值：猜错了（比如在没有 vi 的 Windows 上起 vi）比明说
//! 「没找到编辑器」更难懂。命令可以带参数（`code --wait`），参数里有空格时用引号括起来。
//! Windows 上标准库只会给程序名补 `.exe`，指向 `.cmd` 包装脚本的编辑器要写全名（`code.cmd --wait`）。
//!
//! 编辑器要独占终端：停读键盘的线程、退出全屏、前台跑、回全屏都由 `term::suspend::foreground` 做
//! （和 CLI 终端类登录共用一套），这里回来后再整屏重画。编辑器在前台交互，所以不隐藏窗口，
//! 和别的子进程不同。

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::i18n::{t, tf};
use crate::term::{self as screen, mouse, suspend, Term};

/// 先看的环境变量（惯例：全屏编辑器）。
pub const VISUAL_ENV: &str = "VISUAL";
/// `VISUAL` 没设时看的环境变量。
pub const EDITOR_ENV: &str = "EDITOR";
/// 没找到编辑器：两个环境变量都没设或是空的。
pub const MISSING_KEY: &str = "tui:settingsEdit.editor.missing";
/// 编辑器退出码不是 0，内容不保存。
pub const FAILED_KEY: &str = "tui:settingsEdit.editor.failed";
/// 内容没变（调用方提示用，本模块只回 [`EditOutcome::Unchanged`]）。
pub const UNCHANGED_KEY: &str = "tui:settingsEdit.editor.unchanged";
/// 编辑器起不来（程序不存在、没权限）：带 `editor`、`error`。
pub const SPAWN_FAILED_KEY: &str = "tui:settingsEdit.editor.spawnFailed";
/// 临时文件写不进或读不回：带 `error`。
pub const IO_FAILED_KEY: &str = "tui:settingsEdit.editor.ioFailed";

/// 临时文件名前缀；后面接进程号、时刻和序号，同一进程里连开两次也不重名。
const TEMP_PREFIX: &str = "stabledge-edit-";
/// 临时文件序号。
static SEQ: AtomicU64 = AtomicU64::new(0);

/// 编辑结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditOutcome {
    /// 编辑器正常退出，内容改了：新内容。
    Changed(String),
    /// 编辑器正常退出，内容一字未改。
    Unchanged,
}

/// 编辑失败；[`EditError::message`] 是按当前语言渲染好的提示。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditError {
    /// `VISUAL`、`EDITOR` 都没设或是空的。
    Missing,
    /// 编辑器起不来。
    SpawnFailed { editor: String, error: String },
    /// 编辑器退出码不是 0（被信号结束时没有退出码）。
    Failed { code: Option<i32> },
    /// 临时文件写不进、读不回，或读回来不是 UTF-8。
    Io { error: String },
}

impl EditError {
    /// 文案键。
    pub fn key(&self) -> &'static str {
        match self {
            Self::Missing => MISSING_KEY,
            Self::SpawnFailed { .. } => SPAWN_FAILED_KEY,
            Self::Failed { .. } => FAILED_KEY,
            Self::Io { .. } => IO_FAILED_KEY,
        }
    }

    /// 给用户看的提示（当前界面语言）。
    pub fn message(&self) -> String {
        match self {
            Self::Missing => t(MISSING_KEY),
            Self::SpawnFailed { editor, error } => tf(
                SPAWN_FAILED_KEY,
                &[("editor", editor.as_str()), ("error", error.as_str())],
            ),
            Self::Failed { .. } => t(FAILED_KEY),
            Self::Io { error } => tf(IO_FAILED_KEY, &[("error", error.as_str())]),
        }
    }
}

fn io_error(error: impl std::fmt::Display) -> EditError {
    EditError::Io {
        error: error.to_string(),
    }
}

/// 在全屏界面里用外部编辑器编辑 `initial`。`extension` 是临时文件的扩展名（如 `".md"`，可为空），
/// 编辑器据此选语法高亮。调用期间终端交给编辑器，返回前已恢复全屏并请求整屏重画。
pub fn edit(term: &mut Term, initial: &str, extension: &str) -> Result<EditOutcome, EditError> {
    let command =
        editor_command(env_value(VISUAL_ENV), env_value(EDITOR_ENV)).ok_or(EditError::Missing)?;
    edit_with(initial, extension, |path| {
        // 回全屏失败不盖掉编辑结果（同合并前）：用户刚改完的内容比一次重画要紧，下一帧照样整屏重画。
        let (result, _screen) = suspend::foreground(mouse::is_on(), || run_editor(&command, path));
        screen::force_full_redraw(term);
        result
    })
}

/// 写临时文件 → `run` 编辑 → 读回比较；不管成败临时文件都删掉。
pub(crate) fn edit_with<F>(initial: &str, extension: &str, run: F) -> Result<EditOutcome, EditError>
where
    F: FnOnce(&Path) -> Result<(), EditError>,
{
    let file = TempFile::create(extension, initial)?;
    run(file.path())?;
    let bytes = fs::read(file.path()).map_err(io_error)?;
    let edited = String::from_utf8(bytes).map_err(io_error)?;
    Ok(if edited == initial {
        EditOutcome::Unchanged
    } else {
        EditOutcome::Changed(edited)
    })
}

fn env_value(name: &str) -> Option<String> {
    std::env::var_os(name).map(|value: OsString| value.to_string_lossy().into_owned())
}

/// 编辑器命令（程序和参数）：先 `visual` 后 `editor`，空的或全是空白的当没设。
pub(crate) fn editor_command(
    visual: Option<String>,
    editor: Option<String>,
) -> Option<Vec<String>> {
    [visual, editor]
        .into_iter()
        .flatten()
        .map(|raw| split_command(&raw))
        .find(|parts| !parts.is_empty())
}

/// 按空白切命令行；单引号、双引号里的空白不切，引号本身去掉。
pub(crate) fn split_command(raw: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;
    for c in raw.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => current.push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                has_token = true;
            }
            None if c.is_whitespace() => {
                if has_token {
                    parts.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            None => {
                current.push(c);
                has_token = true;
            }
        }
    }
    if has_token {
        parts.push(current);
    }
    parts
}

/// 前台起编辑器并等它退出（继承终端，不隐藏窗口）。
fn run_editor(command: &[String], path: &Path) -> Result<(), EditError> {
    let (program, args) = command.split_first().ok_or(EditError::Missing)?;
    let status = Command::new(program)
        .args(args)
        .arg(path)
        .status()
        .map_err(|error| EditError::SpawnFailed {
            editor: program.clone(),
            error: error.to_string(),
        })?;
    if status.success() {
        Ok(())
    } else {
        Err(EditError::Failed {
            code: status.code(),
        })
    }
}

/// 系统临时目录里的一个文件，丢弃时删掉。
struct TempFile {
    path: PathBuf,
}

impl TempFile {
    fn create(extension: &str, content: &str) -> Result<Self, EditError> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let seq = SEQ.fetch_add(1, Ordering::SeqCst);
        let name = format!(
            "{TEMP_PREFIX}{}-{nanos}-{seq}{extension}",
            std::process::id()
        );
        let path = std::env::temp_dir().join(name);
        // `create_new`：撞上已有的同名文件就报错，不覆盖、也不在丢弃时删掉别人的文件。
        let mut handle = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(io_error)?;
        let file = Self { path };
        io::Write::write_all(&mut handle, content.as_bytes()).map_err(io_error)?;
        Ok(file)
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(test)]
#[path = "external_editor_tests.rs"]
mod tests;
