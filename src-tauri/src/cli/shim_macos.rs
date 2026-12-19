//! macOS 的 CLI shim（mac 分支）：domode 的 [`super::shim`] 只生成 Windows 的 `<name>.cmd`，zsh / bash
//! 不认 `.cmd`，模型按名字调用能力页已启用的 CLI 一律 `command not found`。这里给 mac 换上 POSIX 版本，
//! 由 `shim.rs` 里几处 `cfg(target_os = "macos")` 钩子选用；筛选、名字校验、计划（[`super::shim::plan`]）
//! 两平台共用，名字规则、大小写去重、目标在 cli-bin 内、目标已被删除等边界与 Windows 一致。
//!
//! - 文件名就是条目名（无扩展名），权限 [`SHIM_MODE`]；先写同目录临时文件、设好权限再 rename；
//! - 内容：`#!/bin/sh`、标记行 [`SHIM_MARKER`]、`exec '<绝对路径>' "$@"`，LF。路径整体用单引号包住，
//!   里面的 `'` 写成 `'\''`，`"`、`$`、反引号、`\` 都按字面传；`exec` 让退出码与信号原样透传；
//! - 认领：只有「首行 `#!/bin/sh`、次行标记」的普通文件是我们的。0.4.6 在 mac 上生成过的 `<name>.cmd`
//!   （首行 `@rem stabledge-cli-shim`）也认，同步时清掉；符号链接、目录、其它文件一律不动；
//! - 同名的用户文件（包括非 UTF-8 的二进制）不覆盖；
//! - 不生成 shim 的本机路径条目，invocation 给登记的绝对路径（[`path_invocation`]）；该有 shim 却没写成
//!   （被用户文件占名、写盘失败）时，`/secure/cli/index` 同样退回绝对路径（[`index_with_path_fallback`]）。

use super::gateway_types::IndexResponse;
use super::types::CliToolEntry;
use crate::runtime_bin::cli_bin_dir;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// shim 第二行标记：首行是 [`SHEBANG`]、次行是它的普通文件才由我们管理（覆盖、删除）。
pub const SHIM_MARKER: &str = "# stabledge-cli-shim";
const SHEBANG: &str = "#!/bin/sh";
/// 0.4.6 在 mac 上也按 Windows 写法生成过 `<name>.cmd`：带这个首行的 `.cmd` 同步时当作过期 shim 删除。
const LEGACY_CMD_MARKER: &str = "@rem stabledge-cli-shim";
const LEGACY_CMD_EXTENSION: &str = "cmd";
/// shim 的权限：所有者可写，所有人可读可执行。
pub const SHIM_MODE: u32 = 0o755;
const EXEC_BITS: u32 = 0o111;
/// 目标路径里出现就不生成：换行会拆开 `exec` 行，NUL 写不进路径。引号、`$` 等由单引号包裹处理。
pub const UNSAFE_TARGET_CHARS: &[char] = &['\r', '\n', '\0'];
/// 认领时只读文件开头这么多字节（不为认领把用户放进来的大文件整个读进内存）。
const HEAD_BYTES: u64 = 256;
/// 写入用的临时文件后缀：带它的文件不参与清理，避免并发同步互删对方还没 rename 的临时文件。
const TMP_SUFFIX: &str = ".stabledge-tmp";
const SINGLE_QUOTE: char = '\'';
/// 单引号串里的 `'`：先结束引号，转义一个 `'`，再重新开始引号。
const QUOTED_SINGLE_QUOTE: &str = "'\\''";
/// 不加引号也能在 bash / zsh 命令行里原样出现的字符（不含 `=`、`~`：放在词首会被 zsh / sh 展开）。
const PLAIN_PUNCTUATION: &str = "/._-+,:@%";
const LINE_END: char = '\n';

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 整体单引号包住，供 shim 内容使用。
fn single_quote(text: &str) -> String {
    let escaped = text.replace(SINGLE_QUOTE, QUOTED_SINGLE_QUOTE);
    format!("{SINGLE_QUOTE}{escaped}{SINGLE_QUOTE}")
}

/// 给模型看的命令行写法：只含普通字符时原样，否则单引号包住。
pub fn shell_quote(text: &str) -> String {
    let plain = !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || PLAIN_PUNCTUATION.contains(c));
    if plain {
        text.to_owned()
    } else {
        single_quote(text)
    }
}

/// shim 文件内容：shebang、标记行、`exec` 目标并透传全部参数。
pub fn content(target: &Path) -> String {
    let quoted = single_quote(&target.display().to_string());
    [
        SHEBANG.to_owned(),
        SHIM_MARKER.to_owned(),
        format!("exec {quoted} \"$@\""),
    ]
    .iter()
    .map(|line| format!("{line}{LINE_END}"))
    .collect()
}

/// shim 文件名：就是条目名（PATH 查找不看扩展名）。
pub fn shim_file_name(name: &str) -> String {
    name.to_owned()
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
}

fn is_legacy_cmd(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(LEGACY_CMD_EXTENSION))
}

/// 同步时参与清理判断的文件：普通文件（不跟随符号链接），且不是写入中的临时文件。
pub fn is_shim_file(path: &Path) -> bool {
    let tmp = path
        .file_name()
        .is_some_and(|file| file.to_string_lossy().ends_with(TMP_SUFFIX));
    is_regular_file(path) && !tmp
}

/// 文件是不是我们生成的 shim：首行 shebang、次行标记；或 0.4.6 留下的 `.cmd`（首行 Windows 标记）。
pub fn is_ours(path: &Path) -> bool {
    if !is_regular_file(path) {
        return false;
    }
    let mut head = Vec::new();
    let read =
        std::fs::File::open(path).and_then(|file| file.take(HEAD_BYTES).read_to_end(&mut head));
    if read.is_err() {
        return false;
    }
    let text = String::from_utf8_lossy(&head);
    let mut lines = text.lines().map(str::trim);
    let (first, second) = (lines.next(), lines.next());
    if first == Some(SHEBANG) && second == Some(SHIM_MARKER) {
        return true;
    }
    is_legacy_cmd(path) && first == Some(LEGACY_CMD_MARKER)
}

fn is_executable(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & EXEC_BITS == EXEC_BITS)
}

/// 我们的 shim、内容一致且可执行：不用重写。
fn is_current(path: &Path, body: &str) -> bool {
    is_ours(path)
        && is_executable(path)
        && std::fs::read(path).is_ok_and(|bytes| bytes == body.as_bytes())
}

fn tmp_path(path: &Path) -> PathBuf {
    let file = path
        .file_name()
        .map(|file| file.to_string_lossy().into_owned())
        .unwrap_or_default();
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(".{file}.{}-{seq}{TMP_SUFFIX}", std::process::id()))
}

/// 先写临时文件、设 [`SHIM_MODE`]，再 rename 到位；失败时删掉临时文件。
fn write_atomic(path: &Path, body: &str) -> std::io::Result<()> {
    let tmp = tmp_path(path);
    let result = std::fs::write(&tmp, body)
        .and_then(|()| std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(SHIM_MODE)))
        .and_then(|()| std::fs::rename(&tmp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// 写入缺失、内容变了或丢了可执行位的 shim；同名的用户文件（含符号链接、二进制）不动。
pub fn refresh(path: &Path, file_name: &str, body: &str) -> std::io::Result<()> {
    match std::fs::symlink_metadata(path) {
        Err(_) => write_atomic(path, body),
        Ok(_) if !is_ours(path) => {
            tracing::warn!(file = %file_name, "no CLI shim: a user file with this name exists");
            Ok(())
        }
        Ok(_) if is_current(path, body) => Ok(()),
        Ok(_) => write_atomic(path, body),
    }
}

/// 不生成 shim 的本机路径条目的调用写法：登记的绝对路径（按需加单引号）。mac 上这些文件所在目录
/// 不在 Agent PATH 上，只写文件名找不到。npx 条目、没有路径或路径不是绝对路径时为 None。
pub fn path_invocation(entry: &CliToolEntry) -> Option<String> {
    if entry.npx_spec.is_some() {
        return None;
    }
    let path = entry.path.as_deref()?;
    Path::new(path).is_absolute().then(|| shell_quote(path))
}

/// `/secure/cli/index` 的兜底：invocation 是条目名、cli-bin 里却没有对应的有效 shim（被用户文件占名、
/// 写盘失败）时，改给登记的绝对路径，模型不会拿到一个必然 `command not found` 的写法。
pub fn index_with_path_fallback(user_root: &Path, mut response: IndexResponse) -> IndexResponse {
    let cli_bin = cli_bin_dir(user_root);
    for tool in &mut response.tools {
        let Some(path) = tool.path.as_deref() else {
            continue;
        };
        if tool.invocation != tool.name || !Path::new(path).is_absolute() {
            continue;
        }
        let shim = cli_bin.join(shim_file_name(&tool.name));
        if !is_current(&shim, &content(Path::new(path))) {
            tracing::warn!(name = %tool.name, "CLI shim unavailable, index falls back to the registered path");
            tool.invocation = shell_quote(path);
        }
    }
    response
}
