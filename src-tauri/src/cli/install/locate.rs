//! 安装后定位：宿主进程的 PATH 是启动时的快照，刚装好的 CLI 往往不在里面，所以另拼一份搜索路径：
//!
//! 0. npm 全局安装时先查应用自己的 prefix（`runtime/npm-global`）：刚装好的就在这里，不能被用户
//!    PATH 里的同名旧版本抢先；
//! 1. 注册表里的用户 / 系统 PATH（`HKCU\Environment`、`HKLM\…\Session Manager\Environment`），
//!    `%VAR%` 用宿主环境展开（不加依赖）；
//! 2. 其他安装器自己的落点：pip 的 user scripts、`%LOCALAPPDATA%\Microsoft\WinGet\Links`；
//! 3. 宿主当前 PATH。
//!
//! 找到就把绝对路径登记进去；找不到返回 None（照样登记，path 留空，提示用户重启后重新检测）。

use super::super::detect;
use super::constants::{CLI_INSTALL_PROBE_TIMEOUT, ENV_LOCALAPPDATA};
use super::package::InstallMode;
use crate::cli::exe_name::resolve_executable_on_disk;
use crate::mcp::constants_launch::{ENV_PATH, ENV_PATHEXT, PATH_LIST_SEPARATOR};
use std::path::{Path, PathBuf};

/// pip `--user` 的脚本目录。macOS 用自己的一份（`<userbase>/bin`，见 `resolve_macos.rs`）。
#[cfg(target_os = "macos")]
use super::resolve::macos::PIP_USER_SCRIPTS_ARGS;
#[cfg(not(target_os = "macos"))]
const PIP_USER_SCRIPTS_ARGS: &[&str] = &[
    "-c",
    "import sysconfig;print(sysconfig.get_path('scripts','nt_user'))",
];
/// winget 便携包的链接目录：`%LOCALAPPDATA%\Microsoft\WinGet\Links`。
const WINGET_LINKS_SEGMENTS: &[&str] = &["Microsoft", "WinGet", "Links"];
/// 注册表里的 PATH 值名与两个位置。
#[cfg(windows)]
const REG_PATH_VALUE: &str = "Path";
#[cfg(windows)]
const REG_USER_ENV_KEY: &str = "Environment";
#[cfg(windows)]
const REG_SYSTEM_ENV_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
#[cfg(any(windows, test))]
const VAR_DELIMITER: char = '%';

/// 把 `%NAME%` 换成 `lookup(NAME)`；查不到的原样保留（与 cmd 的行为一致）。
#[cfg(any(windows, test))]
pub fn expand_vars(text: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(VAR_DELIMITER) {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find(VAR_DELIMITER) else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = &after[..end];
        match lookup(name).filter(|_| !name.is_empty()) {
            Some(value) => out.push_str(&value),
            None => {
                out.push(VAR_DELIMITER);
                out.push_str(name);
                out.push(VAR_DELIMITER);
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// 拼一份搜索 PATH：各段去空、按顺序去重（不区分大小写）。
pub fn join_search_path(parts: &[String]) -> String {
    let mut seen = std::collections::HashSet::new();
    let separator = PATH_LIST_SEPARATOR.to_string();
    parts
        .iter()
        .flat_map(|part| part.split(PATH_LIST_SEPARATOR))
        .map(str::trim)
        .filter(|dir| !dir.is_empty() && seen.insert(dir.to_ascii_lowercase()))
        .collect::<Vec<_>>()
        .join(separator.as_str())
}

/// 在给定搜索路径里找 `name`。
pub fn find_in(name: &str, search_path: &str, pathext: Option<&str>) -> Option<PathBuf> {
    resolve_executable_on_disk(name, Some(search_path), pathext)
}

fn env_var(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

async fn probe_line(program: &Path, args: &[&str]) -> Option<String> {
    detect::run_probe(program, args, CLI_INSTALL_PROBE_TIMEOUT, None)
        .await
        .filter(|out| out.status.success())
        .and_then(|out| detect::first_line(&out.stdout))
}

/// pip / winget 自己的落点目录（可能不在任何 PATH 里）。npm 全局安装的落点就是我们传的 `--prefix`，
/// 不再探测 `npm prefix -g`：那会读到用户 .npmrc 或内置 node 目录，而不是这次实际装到的地方。
async fn installer_dirs(mode: InstallMode, program: &Path) -> Vec<String> {
    match mode {
        InstallMode::NpmGlobal | InstallMode::Npx => Vec::new(),
        InstallMode::Pip => probe_line(program, PIP_USER_SCRIPTS_ARGS)
            .await
            .into_iter()
            .collect(),
        InstallMode::Winget => env_var(ENV_LOCALAPPDATA)
            .map(|dir| {
                let mut path = PathBuf::from(dir);
                path.extend(WINGET_LINKS_SEGMENTS);
                path.display().to_string()
            })
            .into_iter()
            .collect(),
    }
}

/// 按顺序组合搜索段：npm 全局安装时 prefix 排最前，其后注册表 PATH、安装器落点、宿主 PATH。
pub fn search_parts(
    mode: InstallMode,
    npm_prefix_bin: &Path,
    registry: Vec<String>,
    installer: Vec<String>,
    host: Option<String>,
) -> Vec<String> {
    let prefix = (mode == InstallMode::NpmGlobal).then(|| npm_prefix_bin.display().to_string());
    prefix
        .into_iter()
        .chain(registry)
        .chain(installer)
        .chain(host)
        .collect()
}

/// 装好后按登记名定位可执行文件；找不到为 None。
pub async fn locate_installed(
    name: &str,
    mode: InstallMode,
    program: &Path,
    npm_prefix_bin: &Path,
) -> Option<String> {
    let installer = installer_dirs(mode, program).await;
    let host = env_var(ENV_PATH);
    // macOS：宿主 PATH 合并登录 shell 的 PATH（从访达启动时进程 PATH 只有系统目录）。
    #[cfg(target_os = "macos")]
    let host = super::resolve::macos::merged_host_path(host.map(Into::into))
        .and_then(|path| path.into_string().ok());
    let parts = search_parts(mode, npm_prefix_bin, registry_paths(), installer, host);
    let search = join_search_path(&parts);
    let pathext = env_var(ENV_PATHEXT);
    find_in(name, &search, pathext.as_deref()).map(|path| path.display().to_string())
}

#[cfg(windows)]
fn registry_paths() -> Vec<String> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    [
        (HKEY_CURRENT_USER, REG_USER_ENV_KEY),
        (HKEY_LOCAL_MACHINE, REG_SYSTEM_ENV_KEY),
    ]
    .into_iter()
    .filter_map(|(root, key)| registry::read_string(root, key, REG_PATH_VALUE))
    .map(|raw| expand_vars(&raw, env_var))
    .collect()
}

#[cfg(not(windows))]
fn registry_paths() -> Vec<String> {
    Vec::new()
}

#[cfg(windows)]
mod registry {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const U16_BYTES: usize = std::mem::size_of::<u16>();

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 读一个字符串值（REG_SZ / REG_EXPAND_SZ，不展开）；不存在或读失败为 None。
    pub(super) fn read_string(root: HKEY, subkey: &str, value: &str) -> Option<String> {
        let (subkey_w, value_w) = (wide(subkey), wide(value));
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut size: u32 = 0;
        // SAFETY: 两个字符串都以 NUL 结尾且在调用期间存活；pvdata 为空时只回填所需字节数。
        let status = unsafe {
            RegGetValueW(
                root,
                subkey_w.as_ptr(),
                value_w.as_ptr(),
                flags,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(U16_BYTES)];
        // SAFETY: buf 至少 size 字节，RegGetValueW 不会越界写入。
        let status = unsafe {
            RegGetValueW(
                root,
                subkey_w.as_ptr(),
                value_w.as_ptr(),
                flags,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let units: Vec<u16> = buf
            .into_iter()
            .take(size as usize / U16_BYTES)
            .take_while(|unit| *unit != 0)
            .collect();
        Some(String::from_utf16_lossy(&units))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup(name: &str) -> Option<String> {
        match name {
            "USERPROFILE" => Some("C:\\Users\\me".to_owned()),
            "SystemRoot" => Some("C:\\Windows".to_owned()),
            _ => None,
        }
    }

    #[test]
    fn vars_are_expanded_and_unknown_ones_kept() {
        assert_eq!(
            expand_vars("%USERPROFILE%\\bin;%SystemRoot%\\system32", lookup),
            "C:\\Users\\me\\bin;C:\\Windows\\system32"
        );
        assert_eq!(expand_vars("%NOPE%\\x", lookup), "%NOPE%\\x");
        assert_eq!(expand_vars("50%", lookup), "50%");
        assert_eq!(expand_vars("%%", lookup), "%%");
        assert_eq!(expand_vars("plain", lookup), "plain");
    }

    #[test]
    fn search_path_is_deduplicated_in_order() {
        let sep = PATH_LIST_SEPARATOR;
        let parts = vec![format!("a{sep}B{sep}"), format!("b{sep}c"), String::new()];
        assert_eq!(join_search_path(&parts), format!("a{sep}B{sep}c"));
    }

    #[test]
    fn find_in_uses_only_the_given_search_path() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file = if cfg!(windows) { "fresh.exe" } else { "fresh" };
        std::fs::write(dir.path().join(file), b"x").expect("write");
        let search = dir.path().display().to_string();
        assert_eq!(
            find_in("fresh", &search, Some(".exe")),
            Some(dir.path().join(file))
        );
        assert_eq!(find_in("fresh", "", Some(".exe")), None);
    }

    /// npm 全局安装：应用 prefix 里的新版本先于用户 PATH 里的同名旧版本；其他来源不加 prefix。
    #[test]
    fn npm_global_searches_the_app_prefix_first() {
        let (prefix, old) = (
            tempfile::tempdir().expect("p"),
            tempfile::tempdir().expect("o"),
        );
        let file = if cfg!(windows) { "tool.cmd" } else { "tool" };
        for dir in [prefix.path(), old.path()] {
            std::fs::write(dir.join(file), b"x").expect("write");
        }
        let old_dir = old.path().display().to_string();
        let parts = search_parts(
            InstallMode::NpmGlobal,
            prefix.path(),
            vec![old_dir.clone()],
            Vec::new(),
            Some(old_dir.clone()),
        );
        let found = find_in("tool", &join_search_path(&parts), Some(".cmd"));
        assert_eq!(found, Some(prefix.path().join(file)));
        for mode in [InstallMode::Pip, InstallMode::Winget, InstallMode::Npx] {
            let parts = search_parts(mode, prefix.path(), vec![old_dir.clone()], Vec::new(), None);
            assert_eq!(parts, vec![old_dir.clone()]);
        }
    }
}
