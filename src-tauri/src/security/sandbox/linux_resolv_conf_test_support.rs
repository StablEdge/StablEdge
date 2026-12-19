//! `linux_resolv_conf_tests.rs` 的支撑：一台假的系统、联网的策略，和从启动器命令行里取只读路径。

use std::path::{Path, PathBuf};

use super::super::{decide, ResolvConf, Unusable, RESOLV_CONF};
use crate::security::sandbox::linux_args::{build_run_args, SystemRoots, OPT_READONLY};
use crate::security::sandbox::linux_ca_bundle::ResolvedFile;
use crate::security::sandbox::{
    LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy,
};

/// 三台看过的系统（Ubuntu 22.04、24.04，Fedora 44）上链接里写的文字和它指到的真实文件。
pub(super) const RESOLVED_LINK_TEXT: &str = "../run/systemd/resolve/stub-resolv.conf";
pub(super) const RESOLVED_STUB: &str = "/run/systemd/resolve/stub-resolv.conf";
pub(super) const RESOLVED_DIR: &str = "/run/systemd/resolve";
const FILE_LEN: u64 = 920;
const WORKSPACE: &str = "/home/u/project";

pub(super) fn networked() -> NetworkPolicy {
    NetworkPolicy::HttpsProxyAllowlist {
        proxy_port: 18_473,
        proxy_token: "token".to_owned(),
        on_lease_unavailable: LeaseUnavailable::Fail,
    }
}

pub(super) fn policy(network: NetworkPolicy) -> SandboxPolicy {
    SandboxPolicy {
        readonly_roots: Vec::new(),
        executable_roots: Vec::new(),
        writable_roots: vec![PathBuf::from(WORKSPACE)],
        temp_root: PathBuf::from("/var/cache/app/call-1"),
        network,
        runtime: RuntimeKind::Python,
        timeout_secs: 30,
        max_output_bytes: 1024,
        memory_bytes: 536_870_912,
        cpu_percent: 50,
    }
}

pub(super) fn regular(real_path: &str) -> ResolvedFile {
    ResolvedFile {
        real_path: PathBuf::from(real_path),
        is_regular_file: true,
        len: FILE_LEN,
    }
}

/// 一台假的系统：`links` 是「哪个路径是链接、里面写着什么」，`real` 是 `/etc/resolv.conf` 解到底的结果。
pub(super) struct FakeSystem {
    links: Vec<(&'static str, &'static str)>,
    real: Option<ResolvedFile>,
}

impl FakeSystem {
    pub(super) fn new(links: &[(&'static str, &'static str)], real: Option<ResolvedFile>) -> Self {
        Self {
            links: links.to_vec(),
            real,
        }
    }

    pub(super) fn read_link(&self) -> impl Fn(&Path) -> Option<PathBuf> + '_ {
        move |path| {
            // 沙箱看不到的路径上的链接，沙箱里反正走不通，不该去读。
            assert!(
                path.starts_with("/etc") || path.starts_with("/usr"),
                "读了沙箱看不到的路径上的链接：{}",
                path.display()
            );
            self.links
                .iter()
                .find(|(link, _)| Path::new(link) == path)
                .map(|(_, text)| PathBuf::from(text))
        }
    }

    pub(super) fn resolve(&self) -> impl Fn(&Path) -> Option<ResolvedFile> + '_ {
        move |path| {
            assert_eq!(path, Path::new(RESOLV_CONF));
            self.real.clone()
        }
    }

    pub(super) fn decide(&self, policy: &SandboxPolicy) -> ResolvConf {
        decide(policy, self.read_link(), self.resolve())
    }
}

pub(super) fn systemd_resolved() -> FakeSystem {
    FakeSystem::new(
        &[(RESOLV_CONF, RESOLVED_LINK_TEXT)],
        Some(regular(RESOLVED_STUB)),
    )
}

pub(super) fn must_not_read_link(_: &Path) -> Option<PathBuf> {
    panic!("不联网时不该读链接");
}

pub(super) fn must_not_resolve(_: &Path) -> Option<ResolvedFile> {
    panic!("不联网时不该查文件系统");
}

pub(super) fn unusable(reason: Unusable) -> ResolvConf {
    ResolvConf::Unusable(reason)
}

/// 启动器命令行里 `--ro` 后面的路径，按出现顺序。
pub(super) fn readonly_args(policy: &SandboxPolicy, system: &SystemRoots) -> Vec<PathBuf> {
    let command = SandboxCommand {
        program: PathBuf::from("/usr/bin/true"),
        args: Vec::new(),
        cwd: PathBuf::from(WORKSPACE),
        env: Vec::new(),
    };
    let shm_dir = Path::new("/var/cache/app/call-1/.dev-shm");
    build_run_args(&command, policy, system, shm_dir, &[])
        .windows(2)
        .filter(|pair| pair[0] == OPT_READONLY)
        .map(|pair| PathBuf::from(&pair[1]))
        .collect()
}
