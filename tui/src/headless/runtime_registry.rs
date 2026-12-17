//! 终端版运行时登记（W11，Me 终端版对齐稿 §7.1 第 3 条）：本机装了哪些纯终端客户端。
//!
//! Windows 上 Me 图形版的 `seme.exe` 和 npm 的 `seme` 可能同时在 PATH 里。图形版那个遇到全屏和纯终端
//! 参数时要转交给本机的终端版，就靠这个文件找它：
//!
//! ```text
//! %LOCALAPPDATA%\<数据根目录名>\terminal-runtimes.json
//! {"schema":1,"runtimes":[{"path":"…\\stabledge-tui.exe","version":"0.4.7","source":"npm","updatedAt":"…Z"}]}
//! ```
//!
//! - 只有纯终端的 `stabledge-tui` 写：每次启动刷新本机这一条（[`refresh_self`]）。npm 启动器不写。
//! - 每条只有程序路径、版本、来源（`npm` / `zip`）、更新时间，不存任何凭据。
//! - 读时丢掉路径已不存在的条目；选哪条见 [`choose`]。
//! - 写法：读出、改好、写临时文件再改名替换；比本版新的 `schema` 不动（老版本不降级别人的文件）。
//! - 卸载各删各的，失效条目读时自动丢（对齐稿 §7.1 第 8 条）。
//!
//! 判断都是纯函数（测试在 `runtime_registry_tests.rs`）；只有 [`load`]、[`refresh_self`] 碰文件。

use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::flavor::DATA_DIR_NAME;
use crate::update;

/// 登记文件名（在本地应用数据目录的形态子目录下）。
pub const FILE_NAME: &str = "terminal-runtimes.json";
/// 本版写的格式号。
pub const SCHEMA: u32 = 1;
/// Windows 的本地应用数据目录（不漫游，和 npm 缓存同一处）。
const LOCAL_APP_DATA_ENV: &str = "LOCALAPPDATA";
/// 临时文件后缀：同目录写好再改名，读者不会读到半截文件。
const TEMP_SUFFIX: &str = ".tmp";
const PRERELEASE_SEPARATOR: char = '-';
const VERSION_SEPARATOR: char = '.';

/// 这份终端版是怎么装的。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// `npm i -g`（npm 启动器缓存里的那份）。
    Npm,
    /// 手动解压的纯终端 zip。
    Zip,
}

/// 一条登记。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    /// `stabledge-tui` 的绝对路径。
    pub path: PathBuf,
    pub version: String,
    pub source: Source,
    /// RFC 3339 UTC。
    pub updated_at: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    runtimes: Vec<Runtime>,
}

/// 登记文件的位置：`<本地应用数据>\<数据根目录名>\terminal-runtimes.json`。
pub fn registry_path(local_app_data: &Path) -> PathBuf {
    local_app_data.join(DATA_DIR_NAME).join(FILE_NAME)
}

/// 本机的登记文件；只有 Windows 有（Linux 上 Me 的终端包和图形包互斥，用不到）。
pub fn default_path() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    std::env::var_os(LOCAL_APP_DATA_ENV)
        .filter(|value| !value.is_empty())
        .map(|value| registry_path(Path::new(&value)))
}

/// 解析文件内容。读不懂、或是比本版新的格式，都当没有登记。
pub fn parse(text: &str) -> Vec<Runtime> {
    match serde_json::from_str::<Registry>(text) {
        Ok(registry) if registry.schema <= SCHEMA => registry.runtimes,
        _ => Vec::new(),
    }
}

/// 文件是不是比本版新的格式（新格式不改写）。
fn is_newer_schema(text: &str) -> bool {
    serde_json::from_str::<Registry>(text).is_ok_and(|registry| registry.schema > SCHEMA)
}

/// 两个路径是不是同一个程序（Windows 不分大小写）。
fn same_path(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
    } else {
        a == b
    }
}

/// 本次启动该记成什么来源：npm 启动器设了安装来源就是 npm；没设时（比如图形版转交过来、忘了带）
/// 同一路径原来记的是 npm 就保持 npm；其余是 zip。
pub fn source_for(by_npm: bool, previous: Option<Source>) -> Source {
    if by_npm {
        return Source::Npm;
    }
    previous.unwrap_or(Source::Zip)
}

/// 刷新 `entry` 那一条：同路径的替换掉，顺手丢掉路径已不存在的条目。
pub fn upsert(
    runtimes: Vec<Runtime>,
    entry: Runtime,
    exists: impl Fn(&Path) -> bool,
) -> Vec<Runtime> {
    let mut kept: Vec<Runtime> = runtimes
        .into_iter()
        .filter(|runtime| !same_path(&runtime.path, &entry.path) && exists(&runtime.path))
        .collect();
    kept.push(entry);
    kept
}

/// 版本号比较：`x.y.z` 逐段按数字比，同号时正式版大于预发布版（`-beta.1`），预发布段按字面比。
/// 读不出数字的段按 0。
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let (a_core, a_pre) = split_prerelease(a);
    let (b_core, b_pre) = split_prerelease(b);
    let numbers = |core: &str| -> Vec<u64> {
        core.split(VERSION_SEPARATOR)
            .map(|part| part.trim().parse().unwrap_or(0))
            .collect()
    };
    let (a_numbers, b_numbers) = (numbers(a_core), numbers(b_core));
    let width = a_numbers.len().max(b_numbers.len());
    for index in 0..width {
        let left = a_numbers.get(index).copied().unwrap_or(0);
        let right = b_numbers.get(index).copied().unwrap_or(0);
        match left.cmp(&right) {
            Ordering::Equal => {}
            other => return other,
        }
    }
    match (a_pre, b_pre) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(left), Some(right)) => left.cmp(right),
    }
}

fn split_prerelease(version: &str) -> (&str, Option<&str>) {
    match version.trim().split_once(PRERELEASE_SEPARATOR) {
        Some((core, pre)) => (core, Some(pre)),
        None => (version.trim(), None),
    }
}

/// 选一条来用（图形版 `seme` 转交前）：先丢掉路径已不存在的；版本等于图形版 `gui_version` 的优先，
/// 其次版本最新的；版本相同取更新时间晚的。
pub fn choose(
    runtimes: &[Runtime],
    gui_version: Option<&str>,
    exists: impl Fn(&Path) -> bool,
) -> Option<Runtime> {
    let alive: Vec<&Runtime> = runtimes
        .iter()
        .filter(|runtime| exists(&runtime.path))
        .collect();
    let newest = |list: Vec<&Runtime>| {
        list.into_iter()
            .max_by(|a, b| {
                compare_versions(&a.version, &b.version)
                    .then_with(|| a.updated_at.cmp(&b.updated_at))
            })
            .cloned()
    };
    let matching: Vec<&Runtime> = gui_version
        .map(|gui| {
            alive
                .iter()
                .copied()
                .filter(|runtime| compare_versions(&runtime.version, gui) == Ordering::Equal)
                .collect()
        })
        .unwrap_or_default();
    newest(matching).or_else(|| newest(alive))
}

/// 读登记文件（没有或读不懂就是空），并丢掉路径已不存在的条目。
pub fn load(path: &Path) -> Vec<Runtime> {
    let text = fs::read_to_string(path).unwrap_or_default();
    parse(&text)
        .into_iter()
        .filter(|runtime| runtime.path.exists())
        .collect()
}

/// 纯终端 `stabledge-tui` 启动时刷新自己那一条（尽力而为：失败只返回错误，调用方不必理会）。
/// `exe` 是本程序路径，`version` 是本程序版本，来源按 [`source_for`] 取。
pub fn refresh_self(registry: &Path, exe: &Path, version: &str) -> io::Result<()> {
    let text = match fs::read_to_string(registry) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };
    if is_newer_schema(&text) {
        return Ok(());
    }
    let runtimes = parse(&text);
    let previous = runtimes
        .iter()
        .find(|runtime| same_path(&runtime.path, exe))
        .map(|runtime| runtime.source);
    let entry = Runtime {
        path: exe.to_path_buf(),
        version: version.to_owned(),
        source: source_for(update::launched_by_npm(), previous),
        updated_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    };
    let registry_out = Registry {
        schema: SCHEMA,
        runtimes: upsert(runtimes, entry, |path| path.exists()),
    };
    write_atomically(registry, &registry_out)
}

/// `stabledge-tui` 每次启动调：Me 形态、Windows 上刷新本程序那一条；团队版和别的平台什么也不做。
/// 失败不报（写不进去只是图形包的 seme 找不到它，照样能单独用）。
pub fn refresh_current(version: &str) {
    if !cfg!(feature = "me") {
        return;
    }
    let (Some(registry), Ok(exe)) = (default_path(), std::env::current_exe()) else {
        return;
    };
    let _ = refresh_self(&registry, &exe, version);
}

fn write_atomically(path: &Path, registry: &Registry) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let body = serde_json::to_vec_pretty(registry).map_err(io::Error::other)?;
    let mut temp = path.as_os_str().to_owned();
    temp.push(format!(".{}{TEMP_SUFFIX}", std::process::id()));
    let temp = PathBuf::from(temp);
    fs::write(&temp, body)?;
    fs::rename(&temp, path).inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

#[cfg(test)]
#[path = "runtime_registry_tests.rs"]
mod tests;
