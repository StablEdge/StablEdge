//! 识别「Edge 有一个待完成的更新」（pending rename）。
//!
//! Edge 后台更新时，如果有 Edge 进程在跑，新版先落到 `Application\<pv>\` 并留下
//! `Application\new_msedge.exe`，旧壳 `msedge.exe` 等所有 Edge 进程退出后才被换掉；期间 EdgeUpdate
//! 在 `Clients\{GUID}` 下记 `opv`（旧版本）和带 `--rename-msedge-exe` 的 `cmd`。这期间拉起旧壳，
//! Chromium 的 upgrade_util **可能**重启成新版（UPGRADE_RELAUNCHED）、自己以 0 退出：重启出来的
//! 进程不继承 fd 3/4，调试管道当场 EOF，换 profile 也绕不开。这不是必然的：11-24 本机在挂起状态下
//! 实测旧壳照样能起，失败更像是挂起期间某个时间窗里的瞬时状态（比如 EdgeUpdate 正在跑），
//! 所以只在「管道断开 + 移交类退出码」之后才拿这里的证据做分支，根因靠诊断日志定。
//!
//! 这里只读现场、给出证据，不改任何东西；分支选择见 [`super::launch_plan`]。

use super::super::cookies::notes::tagged;
use super::codes;
#[cfg(windows)]
use super::install_probe;
use super::install_probe::UpdateClientState;
use super::locate::is_version_dir_name;
use std::path::{Path, PathBuf};

/// 更新挂起时 Edge 留在 `Application\` 下等着换上去的新壳。
pub const NEW_EXE_NAME: &str = "new_msedge.exe";
/// 每个版本目录里的浏览器主程序。
pub const EXE_NAME: &str = "msedge.exe";
/// EdgeUpdate `cmd` 里表示「还要把 new_msedge.exe 换上去」的开关（小写比较）。
pub const RENAME_SWITCH: &str = "--rename-msedge-exe";
/// 旧版本目录换下来、等着删除时的后缀（小写比较），如 `157.0.4341.60.deleting`。
pub const DELETING_SUFFIX: &str = ".deleting";

/// 安装现场与更新挂起有关的全部证据；没挂起时也会填，供诊断日志用。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdateEvidence {
    /// EdgeUpdate 记的当前版本（挂起时就是新版）。
    pub pv: Option<String>,
    /// EdgeUpdate 记的旧版本；非空即挂起。
    pub opv: Option<String>,
    pub new_exe_present: bool,
    pub cmd_has_rename: bool,
    /// 只作诊断：更新落地后也可能残留很久，单凭它不算挂起。
    // 只有 Windows 的诊断行读它；Linux 上不写诊断行。
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    pub deleting_dir_present: bool,
    /// `<Application>\<pv>\msedge.exe`；`pv` 不是合法版本号或文件不存在时为 `None`。
    pub versioned_exe: Option<PathBuf>,
}

/// 判定为更新挂起后，分支选择和报错要用的信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingUpdate {
    pub pv: Option<String>,
    pub opv: Option<String>,
    /// 可以绕过旧壳直接启动的新版本目录 exe；没有就只能报错。
    pub versioned_exe: Option<PathBuf>,
}

impl UpdateEvidence {
    /// `new_msedge.exe` 存在、`opv` 非空、`cmd` 带 rename，任一成立即判为挂起；
    /// `*.deleting` 目录不参与判定（见字段说明）。
    pub fn is_pending(&self) -> bool {
        self.new_exe_present || self.opv.is_some() || self.cmd_has_rename
    }

    pub fn pending(&self) -> Option<PendingUpdate> {
        self.is_pending().then(|| PendingUpdate {
            pv: self.pv.clone(),
            opv: self.opv.clone(),
            versioned_exe: self.versioned_exe.clone(),
        })
    }
}

/// 汇总 `app_dir`（`...\Edge\Application`）与注册表值里的全部证据；注册表值由调用方给
/// （生产见 [`probe_install`]，单测注入）。
// Linux 上的 `probe_install` 不探测，这里只剩单测在用。
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub fn inspect_update(app_dir: &Path, state: &UpdateClientState) -> UpdateEvidence {
    let pv = non_empty(state.pv.as_deref());
    let versioned_exe = pv
        .as_deref()
        .filter(|version| is_version_dir_name(version))
        .map(|version| app_dir.join(version).join(EXE_NAME))
        .filter(|exe| exe.is_file());
    UpdateEvidence {
        opv: non_empty(state.opv.as_deref()),
        new_exe_present: app_dir.join(NEW_EXE_NAME).is_file(),
        cmd_has_rename: state
            .cmd
            .as_deref()
            .is_some_and(|cmd| cmd.to_ascii_lowercase().contains(RENAME_SWITCH)),
        deleting_dir_present: has_deleting_dir(app_dir),
        versioned_exe,
        pv,
    }
}

/// 生产入口：以 `exe` 所在目录为 `Application` 目录，读真实注册表。
#[cfg(windows)]
pub fn probe_install(exe: &Path) -> UpdateEvidence {
    exe.parent()
        .map(|app_dir| inspect_update(app_dir, &install_probe::read_update_client_state()))
        .unwrap_or_default()
}

/// Linux 上驱动的是 Google Chrome，没有 Edge 那种更新挂起：一律报「没挂起」，启动失败只走换目录那一支。
/// 不看安装目录：就算那里碰巧有同名文件也不该改变 Linux 上的启动路径。
#[cfg(target_os = "linux")]
pub fn probe_install(_exe: &Path) -> UpdateEvidence {
    UpdateEvidence::default()
}

impl PendingUpdate {
    /// `[EDGE_UPDATE_PENDING] …` 报错；`fallback` 是直接启动新版本 exe 的那次尝试及其失败原因。
    pub fn message(&self, fallback: Option<(&Path, &str)>) -> String {
        let versions = match (self.opv.as_deref(), self.pv.as_deref()) {
            (Some(opv), Some(pv)) => codes::UPDATE_VERSIONS_BOTH
                .replace(codes::PLACEHOLDER_OPV, opv)
                .replace(codes::PLACEHOLDER_PV, pv),
            (None, Some(pv)) => codes::UPDATE_VERSIONS_NEW_ONLY.replace(codes::PLACEHOLDER_PV, pv),
            _ => codes::UPDATE_VERSIONS_UNKNOWN.to_string(),
        };
        let mut sentence =
            codes::UPDATE_PENDING_TEMPLATE.replace(codes::PLACEHOLDER_VERSIONS, &versions);
        match fallback {
            Some((exe, detail)) => sentence.push_str(
                &codes::UPDATE_FALLBACK_FAILED
                    .replace(codes::PLACEHOLDER_EXE, &exe.display().to_string())
                    .replace(codes::PLACEHOLDER_DETAIL, detail),
            ),
            None => sentence.push_str(codes::UPDATE_NO_VERSIONED_EXE),
        }
        tagged(codes::EDGE_UPDATE_PENDING, &sentence)
    }
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

fn has_deleting_dir(app_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(app_dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry.path().is_dir()
            && entry
                .file_name()
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(DELETING_SUFFIX)
    })
}

#[cfg(test)]
#[path = "pending_update_tests.rs"]
mod tests;
