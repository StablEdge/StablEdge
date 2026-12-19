//! cli-bin 里 shim 文件的格式。格式是数据（[`ShimFormat`]）：Windows 用 [`CMD_SHIM`]，其他系统用 [`SH_SHIM`]，
//! 这台机器用哪一种只在 [`HOST_SHIM`] 选一次。生成和清理的逻辑在 [`super::shim`]，不分系统，只读这里的数据；
//! 两种格式的用例在任何系统上都跑（shim_tests.rs、shim_sh_tests.rs）。
//!
//! - cmd（`<name>.cmd`）：UTF-8、CRLF，首行是 [`SHIM_MARKER`]；`%` 写成 `%%`，`setlocal DisableDelayedExpansion`
//!   让 `!` 原样保留，退出码原样透传。参数经 `%*` 交给目标程序：cmd 会再解释一次参数里未加引号的
//!   `& | < > ^`，见 docs 里的已知限制；
//! - sh（`<name>`，没有扩展名，带可执行权限）：UTF-8、LF，开头两行是 [`SH_SHIM_HEAD`]；目标路径放在单引号里
//!   （`'` 写成 `'\''`），`exec` 直接换成目标进程，参数经 `"$@"` 逐个原样传递，退出码就是目标进程的。

use std::path::Path;

/// cmd shim 的首行标记：带这个标记的文件才由我们管理（覆盖、删除）。
pub const SHIM_MARKER: &str = "@rem stabledge-cli-shim";
/// cmd shim 的扩展名（cmd 与 PowerShell 都按 PATHEXT 认 `.cmd`）。
const SHIM_EXTENSION: &str = "cmd";
const SHIM_SETLOCAL: &str = "@setlocal DisableDelayedExpansion";
const SHIM_EXIT: &str = "@exit /b %ERRORLEVEL%";
const PERCENT: &str = "%";
const PERCENT_ESCAPED: &str = "%%";
/// sh shim 的开头两行：解释器行和标记行。
pub const SH_SHIM_HEAD: &[&str] = &["#!/bin/sh", "# stabledge-cli-shim"];
const SINGLE_QUOTE: &str = "'";
/// 单引号字符串里放一个 `'`：先结束引号，写一个转义的 `'`，再重新开始引号。
const SINGLE_QUOTE_ESCAPED: &str = r"'\''";

/// 一种 shim 文件格式。
pub struct ShimFormat {
    /// 文件开头固定的几行，最后一行是标记。开头逐行对得上的文件才由我们管理（覆盖、删除）。
    pub(super) head: &'static [&'static str],
    /// 文件扩展名；没有时文件名就是登记名。清理时，有扩展名的格式只看这个扩展名的文件。
    extension: Option<&'static str>,
    line_end: &'static str,
    /// 目标路径里出现就不生成：会提前结束引号或拆行的字符。
    pub(super) unsafe_target_chars: &'static [char],
    /// 文件名是否区分大小写：不区分时，只差大小写的名字算同一个文件，只取登记表里的第一条。
    exact_file_names: bool,
    /// 写完后是否加可执行权限（靠权限位决定能不能执行的系统）。
    pub(super) executable: bool,
    /// 开头之后的各行：调用目标，透传参数和退出码。入参是目标的绝对路径。
    body: fn(&str) -> Vec<String>,
}

fn cmd_body(target: &str) -> Vec<String> {
    let quoted = target.replace(PERCENT, PERCENT_ESCAPED);
    vec![
        SHIM_SETLOCAL.to_owned(),
        format!("@\"{quoted}\" %*"),
        SHIM_EXIT.to_owned(),
    ]
}

fn sh_body(target: &str) -> Vec<String> {
    let quoted = target.replace(SINGLE_QUOTE, SINGLE_QUOTE_ESCAPED);
    vec![format!("exec '{quoted}' \"$@\"")]
}

/// `<name>.cmd`。引号会提前结束 `@"<路径>"`，控制字符会拆行。
pub const CMD_SHIM: ShimFormat = ShimFormat {
    head: &[SHIM_MARKER],
    extension: Some(SHIM_EXTENSION),
    line_end: "\r\n",
    unsafe_target_chars: &['"', '\r', '\n', '\0'],
    exact_file_names: false,
    executable: false,
    body: cmd_body,
};

/// `<name>`（没有扩展名的 `/bin/sh` 脚本）。单引号已转义，只有控制字符不行。
pub const SH_SHIM: ShimFormat = ShimFormat {
    head: SH_SHIM_HEAD,
    extension: None,
    line_end: "\n",
    unsafe_target_chars: &['\r', '\n', '\0'],
    exact_file_names: true,
    executable: true,
    body: sh_body,
};

/// 这台机器用的格式，只在这里选一次。
pub const HOST_SHIM: &ShimFormat = if cfg!(windows) { &CMD_SHIM } else { &SH_SHIM };

impl ShimFormat {
    /// shim 文件内容：开头几行加调用目标的各行，每行以本格式的换行结尾。
    pub fn content(&self, target: &Path) -> String {
        let body = (self.body)(&target.display().to_string());
        self.head
            .iter()
            .map(|line| (*line).to_owned())
            .chain(body)
            .map(|line| format!("{line}{}", self.line_end))
            .collect()
    }

    /// 登记名对应的 shim 文件名。
    pub fn file_name(&self, name: &str) -> String {
        match self.extension {
            Some(extension) => format!("{name}.{extension}"),
            None => name.to_owned(),
        }
    }

    /// 文件名的比较键：键相同就是同一个文件。
    pub(super) fn key(&self, file_name: &str) -> String {
        if self.exact_file_names {
            file_name.to_owned()
        } else {
            file_name.to_ascii_lowercase()
        }
    }

    /// 清理时这个文件要不要看：有扩展名的格式只看自己扩展名的文件，没有扩展名的格式每个文件都看。
    pub(super) fn may_be_shim(&self, path: &Path) -> bool {
        match self.extension {
            Some(extension) => path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case(extension)),
            None => true,
        }
    }
}
