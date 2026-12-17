//! 联网的 Skill 脚本验站点证书时，用系统的哪个根证书文件。
//!
//! 宿主的代理只放隧道，不拆 TLS（`network_proxy.rs`）：脚本看到的是真站点的证书，要拿系统的
//! 根证书去验。包里的 Python 不带根证书，默认只找 `/etc/ssl/cert.pem` 和 `/etc/ssl/certs`，
//! 各发行版不一定都有。所以带联网的调用由宿主把系统的证书文件经 `SSL_CERT_FILE` 明确交给脚本，
//! 不靠解释器的默认路径。
//!
//! - 只在带联网的调用里设；只设 `SSL_CERT_FILE`，不设 `SSL_CERT_DIR`。
//! - 调用方已经给了这个变量的，不盖。目前没有调用方会给：脚本的环境只有 `skill_script/runtime.rs` 拼的固定几项
//!   和同一个文件里 `attach_network` 加的代理变量，Skill 声明和模型传参都进不了环境。留这一支是为了以后有
//!   调用方要自己指定时不被这里悄悄换掉。
//! - 变量名要过启动器 `--env-pass` 的名字检查（启动器 `env_pass.rs`：不准 `LD_` 开头和 glibc 给特权程序
//!   清掉的那份名单），`SSL_CERT_FILE` 不在其中；启动器那边有用例钉着。
//! - 表里一个能用的都没有：不设，调用照常执行。解释器退回它自己的默认路径；还是找不到，脚本
//!   报证书验证失败，不会不验就连出去。这不算沙箱不可用，不为它报错，只记一行日志。
//! - 日志只记找没找到，不记路径。
//!
//! 这里只交系统自己的证书文件，绝不放我们的证书：代理不看内容，没有要脚本信任的自签证书。

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use super::linux_args::{SYSTEM_ETC, SYSTEM_USR};
use super::{NetworkPolicy, SandboxCommand};

/// OpenSSL 认的环境变量：值是一个 PEM 文件，里面是全部受信任的根证书。
pub(super) const ENV_SSL_CERT_FILE: &str = "SSL_CERT_FILE";

/// 各发行版把全部受信任的根证书拼成一个 PEM 文件放的位置，按顺序取第一个能用的。
/// 每个位置在哪些系统上实际看到过，记在 docs/Linux沙箱已验证系统.md；在新系统上看到别的位置
/// 就在这里加一行，带出处。
pub(super) const CA_BUNDLE_CANDIDATES: &[&str] = &[
    // Debian、Ubuntu：`ca-certificates` 包，由 `update-ca-certificates` 生成。
    // Ubuntu 22.04、24.04 上看到过，是实体文件。
    "/etc/ssl/certs/ca-certificates.crt",
    // Fedora：`ca-certificates` 包，由 `update-ca-trust` 生成。
    // Fedora 44 上看到过，那里只有这一处。
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    // Fedora 的老位置，指到上一个文件的链接。Fedora 44 已经不带；
    // 留给更早的版本，没在哪台系统上亲眼看到过。
    "/etc/pki/tls/certs/ca-bundle.crt",
];

/// 沙箱里一定看得到的系统目录（`linux_args.rs` 每次调用都给）。证书文件解开链接后的真实路径要
/// 落在这里面，不然沙箱里按这个名字打不开。
const VISIBLE_ROOTS: [&str; 2] = [SYSTEM_ETC, SYSTEM_USR];

/// 一个候选位置解开链接以后是什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ResolvedFile {
    pub real_path: PathBuf,
    pub is_regular_file: bool,
    pub len: u64,
}

/// 这次调用的证书文件怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CaBundle {
    /// 不联网，或者调用方自己给了 `SSL_CERT_FILE`：不动。
    NotNeeded,
    /// 把这个文件交给脚本。
    Provide(&'static Path),
    /// 表里的位置一个都不能用。
    NotFound,
}

/// 查文件系统：解开链接，看是不是普通文件、多大。不存在或读不了返回 `None`。
pub(super) fn resolve_on_disk(path: &Path) -> Option<ResolvedFile> {
    let real_path = std::fs::canonicalize(path).ok()?;
    let metadata = std::fs::metadata(&real_path).ok()?;
    Some(ResolvedFile {
        real_path,
        is_regular_file: metadata.is_file(),
        len: metadata.len(),
    })
}

/// 能用：普通文件、不是空的、真实路径在沙箱看得到的系统目录里。
fn is_usable(file: &ResolvedFile) -> bool {
    file.is_regular_file
        && file.len > 0
        && VISIBLE_ROOTS
            .iter()
            .any(|root| file.real_path.starts_with(root))
}

/// 表里第一个能用的位置。交给脚本的是表里的名字本身（各发行版固定的位置），不是解开后的真实路径。
/// `resolve` 由调用方给（正式代码查文件系统），这里不碰系统。
pub(super) fn find_ca_bundle(
    resolve: impl Fn(&Path) -> Option<ResolvedFile>,
) -> Option<&'static Path> {
    CA_BUNDLE_CANDIDATES
        .iter()
        .copied()
        .map(Path::new)
        .find(|&candidate| resolve(candidate).is_some_and(|file| is_usable(&file)))
}

/// 按策略和调用方已有的环境变量定。不联网、或调用方已经给了这个变量时不查文件系统。
pub(super) fn decide(
    network: &NetworkPolicy,
    env: &[(OsString, OsString)],
    resolve: impl Fn(&Path) -> Option<ResolvedFile>,
) -> CaBundle {
    let already_set = env
        .iter()
        .any(|(name, _)| name.as_os_str() == OsStr::new(ENV_SSL_CERT_FILE));
    match network {
        NetworkPolicy::Deny => CaBundle::NotNeeded,
        NetworkPolicy::HttpsProxyAllowlist { .. } if already_set => CaBundle::NotNeeded,
        NetworkPolicy::HttpsProxyAllowlist { .. } => match find_ca_bundle(resolve) {
            Some(path) => CaBundle::Provide(path),
            None => CaBundle::NotFound,
        },
    }
}

/// 带联网的调用：给命令加上 `SSL_CERT_FILE`。返回值只给测试看。
pub(super) fn apply(
    command: &mut SandboxCommand,
    network: &NetworkPolicy,
    resolve: impl Fn(&Path) -> Option<ResolvedFile>,
) -> CaBundle {
    let decision = decide(network, &command.env, resolve);
    match decision {
        CaBundle::NotNeeded => {}
        CaBundle::Provide(path) => {
            command.env.push((
                OsString::from(ENV_SSL_CERT_FILE),
                path.as_os_str().to_owned(),
            ));
            tracing::info!("联网的沙箱调用：已把系统的根证书文件交给脚本");
        }
        CaBundle::NotFound => tracing::warn!(
            "联网的沙箱调用：没找到系统的根证书文件，脚本验证站点证书可能失败（请确认系统装了 ca-certificates）"
        ),
    }
    decision
}

#[cfg(test)]
#[path = "linux_ca_bundle_tests.rs"]
mod tests;
