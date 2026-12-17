//! 第 6 步：核对包。验签通过以后才走到这里，读的全是管理员目录里的那份拷贝。
//!
//! 顺序：认类型并改名 → 本机有没有对应的安装程序、已装的是什么 → 读包里写的 → 包名、架构、
//! epoch → 版本必须严格更高 → 磁盘。包是 deb 就只认 dpkg 这边，是 rpm 就只认 rpm 这边。
//!
//! 同一把密钥也签 Windows 包和别的产品的包，所以「是我们签的」不等于「可以装」；我们签过的
//! 旧版本同样不能装（把用户降回有漏洞的版本）。Fedora 上 dnf 不拦降级，这里是唯一一道闸。
//!
//! 输出怎么解析在 package_parse.rs，版本怎么比在 version.rs。

use std::ffi::OsString;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::constants::{
    APT_GET, DEB_ARCH, DEB_STATUS_INSTALLED, DISK_MARGIN_BYTES, DNF, DPKG, DPKG_DEB, DPKG_QUERY,
    PACKAGE_NAME, RPM, RPM_ARCH, RPM_EPOCH_ZERO, STAGED_DEB_NAME, STAGED_RPM_NAME,
};
use crate::constants_cmd::{
    DEB_QUERY_FIELDS, DEB_STATUS_HALF_CONFIGURED, DEB_STATUS_HOLD_PREFIX, DPKG_COMPARE_ARG,
    DPKG_COMPARE_GREATER, DPKG_DEB_FIELD_ARG, DPKG_QUERY_ARGS, MAGIC_PROBE_BYTES,
    RPM_QUERY_FILE_ARGS, RPM_QUERY_INSTALLED_ARGS,
};
use crate::package_parse::{
    detect_kind, parse_deb_fields, parse_deb_installed, parse_rpm_fields, parse_rpm_installed,
    CandidateFields, PkgId, PkgKind,
};
use crate::report::{Failure, Outcome};
use crate::staging::Staged;
use crate::sys::{Layout, QueryOutput, System};
use crate::version::{self, Verdict};

/// 查询成功时的退出码。
const EXIT_OK: i32 = 0;

fn fail(outcome: Outcome, reason: &'static str) -> Failure {
    Failure::new(outcome, reason)
}

/// 核对通过后交给安装那一步的东西。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub kind: PkgKind,
    /// 装之前已装的版本。
    pub before: PkgId,
    /// 要装的版本。
    pub candidate: PkgId,
}

/// 本机上 `stabledge` 这个包现在的样子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Installed {
    /// 装好的。
    Healthy(PkgId),
    /// deb 上一次安装后脚本失败留下的（`half-configured`）。装之前放它过去：实测再装更高修订
    /// 能装上，不放的话修好的包送不到这些机器上。装完确认时不算装好。
    Repairable(PkgId),
    /// deb 被用户锁住不升（`apt-mark hold`）。不去动它，单独报给宿主。rpm 这边没有对应的查法
    /// （dnf 的版本锁是插件，`rpm -q` 看不到），不会是这一种。
    Held,
    /// 没装、状态不对、查出两个版本、查不了。
    Unusable,
}

fn os_args(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

/// 退出码是 0 才要它的输出。
fn clean_stdout(output: Option<QueryOutput>) -> Option<Vec<u8>> {
    output
        .filter(|output| output.exit == Some(EXIT_OK))
        .map(|output| output.stdout)
}

/// 查本机已装的。装之前、装之后各查一次（install.rs），用的是同一个函数。
pub fn query_installed(system: &dyn System, kind: PkgKind, scratch: &Path) -> Installed {
    match kind {
        PkgKind::Deb => {
            let mut args = os_args(&DPKG_QUERY_ARGS);
            args.push(OsString::from(PACKAGE_NAME));
            let parsed = clean_stdout(system.query(DPKG_QUERY, &args, scratch))
                .and_then(|stdout| parse_deb_installed(&stdout));
            match parsed {
                Some((status, id)) if status == DEB_STATUS_INSTALLED => Installed::Healthy(id),
                Some((status, id)) if status == DEB_STATUS_HALF_CONFIGURED => {
                    Installed::Repairable(id)
                }
                Some((status, _)) if status.starts_with(DEB_STATUS_HOLD_PREFIX) => Installed::Held,
                _ => Installed::Unusable,
            }
        }
        PkgKind::Rpm => {
            let mut args = os_args(&RPM_QUERY_INSTALLED_ARGS);
            args.push(OsString::from(PACKAGE_NAME));
            clean_stdout(system.query(RPM, &args, scratch))
                .and_then(|stdout| parse_rpm_installed(&stdout))
                .map_or(Installed::Unusable, Installed::Healthy)
        }
    }
}

/// 读拷贝的开头几个字节认类型。
fn read_kind(package: &Path) -> Option<PkgKind> {
    let mut head = Vec::new();
    File::open(package)
        .ok()?
        .take(MAGIC_PROBE_BYTES)
        .read_to_end(&mut head)
        .ok()?;
    detect_kind(&head)
}

/// 读包里写的那几项。查询工具起不来或超时是本机的问题（14），它说读不了、或者输出认不出，
/// 是包的问题（12）。
fn read_candidate(
    system: &dyn System,
    kind: PkgKind,
    staged: &Staged,
) -> Result<CandidateFields, Failure> {
    let package = staged.package().as_os_str().to_owned();
    let (program, args) = match kind {
        PkgKind::Deb => {
            let mut args = vec![OsString::from(DPKG_DEB_FIELD_ARG), package];
            args.extend(os_args(&DEB_QUERY_FIELDS));
            (DPKG_DEB, args)
        }
        PkgKind::Rpm => {
            let mut args = os_args(&RPM_QUERY_FILE_ARGS);
            args.push(package);
            (RPM, args)
        }
    };
    let output = system
        .query(program, &args, staged.dir())
        .ok_or_else(|| fail(Outcome::BadSystemState, "读包信息的工具起不来或超时"))?;
    let stdout = clean_stdout(Some(output));
    let fields = match kind {
        PkgKind::Deb => stdout.and_then(|stdout| parse_deb_fields(&stdout)),
        PkgKind::Rpm => stdout.and_then(|stdout| parse_rpm_fields(&stdout)),
    };
    fields.ok_or_else(|| fail(Outcome::BadPackage, "读不出包名、版本、架构或安装后大小"))
}

/// 包名、架构、epoch。架构是编译时的常量，不问系统。
fn check_identity(kind: PkgKind, fields: &CandidateFields) -> Result<(), Failure> {
    let expected_arch = match kind {
        PkgKind::Deb => DEB_ARCH,
        PkgKind::Rpm => RPM_ARCH,
    };
    if fields.name != PACKAGE_NAME {
        return Err(fail(Outcome::BadPackage, "包名不对"));
    }
    if fields.arch != expected_arch {
        return Err(fail(Outcome::BadPackage, "架构不对"));
    }
    if matches!(&fields.epoch, Some(epoch) if epoch != RPM_EPOCH_ZERO) {
        return Err(fail(Outcome::BadPackage, "epoch 不是 0"));
    }
    Ok(())
}

/// 两边都过格式校验，要装的必须严格更高。deb 和 rpm 的写法混在一起（不会出现）当作包不对。
fn compare(before: &PkgId, candidate: &PkgId) -> Verdict {
    match (before, candidate) {
        (PkgId::Deb(installed), PkgId::Deb(wanted)) => version::judge_deb(installed, wanted),
        (
            PkgId::Rpm {
                version: installed_version,
                release: installed_release,
            },
            PkgId::Rpm { version, release },
        ) => version::judge_rpm(installed_version, installed_release, version, release),
        _ => Verdict::BadCandidate,
    }
}

/// deb 上让 dpkg 再比一次，结论和自己的不一样就拒绝。两个版本字符串都已过格式校验
/// （只有数字、点和一个横线），不会被当成选项。
fn dpkg_agrees(system: &dyn System, plan: &Plan, scratch: &Path) -> Result<(), Failure> {
    let (PkgId::Deb(installed), PkgId::Deb(wanted)) = (&plan.before, &plan.candidate) else {
        return Ok(());
    };
    let args = os_args(&[
        DPKG_COMPARE_ARG,
        wanted.as_str(),
        DPKG_COMPARE_GREATER,
        installed.as_str(),
    ]);
    match system.query(DPKG, &args, scratch) {
        Some(output) if output.exit == Some(EXIT_OK) => Ok(()),
        Some(_) => Err(fail(Outcome::BadPackage, "dpkg 不认为这个版本更高")),
        None => Err(fail(Outcome::BadSystemState, "dpkg 起不来或超时")),
    }
}

/// 第 6 步。成功时拷贝已经改成带扩展名的名字。
pub fn inspect(system: &dyn System, layout: &Layout, staged: &mut Staged) -> Result<Plan, Failure> {
    let kind = read_kind(staged.package())
        .ok_or_else(|| fail(Outcome::BadPackage, "不是 deb 也不是 rpm"))?;
    let (staged_name, installer) = match kind {
        PkgKind::Deb => (STAGED_DEB_NAME, APT_GET),
        PkgKind::Rpm => (STAGED_RPM_NAME, DNF),
    };
    staged
        .rename_package(staged_name)
        .map_err(|_| fail(Outcome::BadSystemState, "给拷贝改不了名"))?;
    // 用 rpm-ostree 的系统有 rpm 没有 dnf：在这里就拒绝，不走到安装那一步再报错。
    if !system.program_exists(installer) {
        return Err(fail(Outcome::BadSystemState, "本机没有对应的安装程序"));
    }
    let before = match query_installed(system, kind, staged.dir()) {
        Installed::Healthy(id) | Installed::Repairable(id) => id,
        Installed::Held => {
            return Err(fail(
                Outcome::PackageHeld,
                "stabledge 这个包被锁住不升（apt-mark hold），解除以后才能更新",
            ));
        }
        Installed::Unusable => {
            return Err(fail(
                Outcome::BadSystemState,
                "查不到已装的 stabledge，或者它的状态不对",
            ));
        }
    };
    let fields = read_candidate(system, kind, staged)?;
    check_identity(kind, &fields)?;
    match compare(&before, &fields.id) {
        Verdict::Newer => {}
        Verdict::NotNewer => return Err(fail(Outcome::NotNewer, "版本不比已装的高")),
        Verdict::BadCandidate => return Err(fail(Outcome::BadPackage, "包的版本写法不对")),
        Verdict::BadInstalled => {
            return Err(fail(Outcome::BadSystemState, "已装的版本认不出"));
        }
    }
    let plan = Plan {
        kind,
        before,
        candidate: fields.id,
    };
    dpkg_agrees(system, &plan, staged.dir())?;
    let free = system
        .free_bytes(&layout.install_root_dir)
        .ok_or_else(|| fail(Outcome::BadSystemState, "查不出安装目标盘还剩多少空间"))?;
    if free < fields.installed_bytes.saturating_add(DISK_MARGIN_BYTES) {
        return Err(fail(Outcome::NoSpace, "安装目标盘放不下"));
    }
    Ok(plan)
}

#[cfg(test)]
#[path = "package_tests.rs"]
mod tests;
