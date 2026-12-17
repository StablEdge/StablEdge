//! `seme --version` 第二行起：用的是哪个 `seme`（Me 终端版对齐稿 §7.1 第 5 条）。
//!
//! 只在 Me、Windows 上打（那里图形包和终端版可以同时装、两个 `seme` 都在 PATH 里）；第一行
//! `<名字> <版本>` 由调用方照旧打印，打包检查只认那一行。依次是：
//! - 本程序的来源和路径（图形版自带 / npm / zip）；
//! - 图形包的 `seme` 还说全屏界面会转交给哪份终端版（[`runtime_registry`]），没装就说没装；
//! - PATH 里另一个 `seme`：它的版本和路径；排在最前（直接敲 `seme` 用的是它）时另说一句。
//!   图形包的是 `seme.exe`，npm 的是垫片 `seme.cmd`，按扩展名分；版本分别取图形版卸载项
//!   （[`crate::gui_install`]）和登记文件里 npm 来源的那份。

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::runtime_registry::{self, Runtime, Source};
use crate::flavor::CLI_NAME;
use crate::gui_install::{self, GuiInstall};
use crate::i18n::t;

const PATH_ENV: &str = "PATH";
const PATHEXT_ENV: &str = "PATHEXT";
/// 系统没设 `PATHEXT` 时 cmd 用的默认值。
const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";
const PATHEXT_SEPARATOR: char = ';';
const EXE_EXTENSION: &str = "exe";

/// 本程序是哪一份。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Own {
    /// 图形包里的 `seme.exe`。
    Gui,
    /// npm 装的终端版（经垫片 `seme.cmd` 拉起）。
    Npm,
    /// 解压的纯终端 zip。
    Zip,
}

impl Own {
    /// 纯终端客户端自己是哪一份：npm 启动器拉起的是 npm，否则是 zip。
    pub fn terminal() -> Self {
        if crate::update::launched_by_npm() {
            Self::Npm
        } else {
            Self::Zip
        }
    }
}

/// 打印第二行起的说明（不是 Me 或不是 Windows 时什么也不打）。`app_version` 是本程序的版本。
pub fn print_extra(own: Own, app_version: &str) {
    if !cfg!(all(feature = "me", windows)) {
        return;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let runtimes = runtime_registry::default_path()
        .map(|registry| runtime_registry::load(&registry))
        .unwrap_or_default();
    let path_var = std::env::var_os(PATH_ENV).unwrap_or_default();
    let pathext = std::env::var(PATHEXT_ENV).unwrap_or_else(|_| DEFAULT_PATHEXT.to_owned());
    let found = on_path(&path_var, &pathext, CLI_NAME, Path::is_file);
    let context = Context {
        own,
        exe,
        app_version: app_version.to_owned(),
        runtimes,
        gui: gui_install::find(),
        on_path: found,
    };
    for line in lines(&context) {
        println!("{line}");
    }
}

/// 拼说明用到的全部事实（纯数据，单测直接造）。
pub(crate) struct Context {
    pub own: Own,
    pub exe: PathBuf,
    pub app_version: String,
    pub runtimes: Vec<Runtime>,
    pub gui: Option<GuiInstall>,
    /// PATH 里的 `seme`，按命令行查找的先后。
    pub on_path: Vec<PathBuf>,
}

/// 第二行起的每一行。
pub(crate) fn lines(context: &Context) -> Vec<String> {
    let path = context.exe.display().to_string();
    let source_key = match context.own {
        Own::Gui => "tui:cli.versionFromGui",
        Own::Npm => "tui:cli.versionFromNpm",
        Own::Zip => "tui:cli.versionFromZip",
    };
    let mut lines = vec![t!(source_key, path = path)];
    if context.own == Own::Gui {
        let target =
            runtime_registry::choose(&context.runtimes, Some(&context.app_version), |_: &Path| {
                true
            });
        lines.push(match target {
            Some(runtime) => t!(
                "tui:cli.versionTerminal",
                version = runtime.version,
                path = runtime.path.display()
            ),
            None => t("tui:cli.versionNoTerminal"),
        });
    }
    let own_index = own_index(context);
    for (index, other) in context.on_path.iter().enumerate() {
        if Some(index) == own_index {
            continue;
        }
        let key = if index == 0 {
            "tui:cli.versionOtherFirst"
        } else {
            "tui:cli.versionOther"
        };
        lines.push(t!(
            key,
            name = CLI_NAME,
            version = other_version(context, other),
            path = other.display()
        ));
    }
    lines
}

/// 本程序在 PATH 查找结果里排第几：图形包按路径认自己；npm 认第一个垫片；zip 不在 PATH 里。
fn own_index(context: &Context) -> Option<usize> {
    match context.own {
        Own::Gui => context
            .on_path
            .iter()
            .position(|path| same_path(path, &context.exe)),
        Own::Npm => context.on_path.iter().position(|path| !is_exe(path)),
        Own::Zip => None,
    }
}

fn other_version(context: &Context, other: &Path) -> String {
    let version = if is_exe(other) {
        context.gui.as_ref().and_then(|gui| gui.version.clone())
    } else {
        let npm: Vec<Runtime> = context
            .runtimes
            .iter()
            .filter(|runtime| runtime.source == Source::Npm)
            .cloned()
            .collect();
        runtime_registry::choose(&npm, None, |_: &Path| true).map(|runtime| runtime.version)
    };
    version.unwrap_or_else(|| t("tui:cli.versionUnknown"))
}

fn is_exe(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| extension.eq_ignore_ascii_case(EXE_EXTENSION))
}

/// Windows 路径不分大小写。
fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy()
        .eq_ignore_ascii_case(&b.to_string_lossy())
}

/// 像 cmd 那样在 PATH 里找 `name`：按目录先后，每个目录按 `PATHEXT` 的先后取第一个存在的；
/// 同一个目录在 PATH 里出现多次只算一次。
pub(crate) fn on_path(
    path_var: &OsStr,
    pathext: &str,
    name: &str,
    is_file: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let extensions: Vec<&str> = pathext
        .split(PATHEXT_SEPARATOR)
        .map(str::trim)
        .filter(|extension| !extension.is_empty())
        .collect();
    let mut found: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let hit = extensions
            .iter()
            .map(|extension| dir.join(format!("{name}{extension}")))
            .find(|candidate| is_file(candidate));
        if let Some(hit) = hit {
            if !found.iter().any(|seen| same_path(seen, &hit)) {
                found.push(hit);
            }
        }
    }
    found
}

#[cfg(test)]
#[path = "version_info_tests.rs"]
mod tests;
