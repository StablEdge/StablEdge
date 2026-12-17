use std::time::{SystemTime, UNIX_EPOCH};

// 关掉 `gui` feature（纯终端宿主 `stabledge-host`）时的 Windows 资源与 manifest。
#[cfg(not(feature = "gui"))]
#[path = "build_host.rs"]
mod host_build;

const DEFAULT_RELEASE_IMAGE_HOST: &str = "release-images.example.com";

/// Linux 包的修订号文件（相对 `src-tauri/`），出包脚本和应用内更新读同一份。
/// 个人版 StablEdge Me（feature `me`）有自己的一份（scripts/linux/linux-product-table.mjs 的 releaseFilesDir）。
#[cfg(not(feature = "me"))]
const LINUX_PACKAGE_REVISION_FILE: &str = "linux/package-revision";
#[cfg(feature = "me")]
const LINUX_PACKAGE_REVISION_FILE: &str = "linux/me/package-revision";
/// 修订号编进程序时用的环境变量名，`package_identity` 用 `env!` 读它（图形版和纯终端宿主都编）。
const LINUX_PACKAGE_REVISION_ENV: &str = "STABLEDGE_LINUX_PACKAGE_REVISION";
/// 修订号的范围，和 `update-helper` 的 `REVISION_MIN` / `REVISION_MAX` 一致。
const LINUX_PACKAGE_REVISION_MIN: u32 = 1;
const LINUX_PACKAGE_REVISION_MAX: u32 = 2_147_483_647;
/// Cargo 给构建脚本的目标系统名，以及 Linux 的取值。
const TARGET_OS_ENV: &str = "CARGO_CFG_TARGET_OS";
const LINUX_TARGET_OS: &str = "linux";

fn main() {
    println!("cargo:rerun-if-env-changed=STABLEDGE_BUILDER_ED25519_PUBLIC_KEY_B64");
    println!("cargo:rerun-if-env-changed=STABLEDGE_RELEASE_IMAGE_HOSTS");
    let release_image_hosts = std::env::var("STABLEDGE_RELEASE_IMAGE_HOSTS")
        .unwrap_or_else(|_| DEFAULT_RELEASE_IMAGE_HOST.to_owned());
    let release_image_hosts = normalize_release_image_hosts(&release_image_hosts);
    println!("cargo:rustc-env=STABLEDGE_RELEASE_IMAGE_HOSTS={release_image_hosts}");
    // 编译期注入构建时间（Unix 秒），供 `app_version_info` 命令回传给设置→关于页。
    // 默认 Cargo 仅在包内文件变化时重跑本脚本，故时间戳约等于"最近一次（净）
    // 构建"时刻；发布流水线走 clean build 时最准确。
    let build_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    println!("cargo:rustc-env=STABLEDGE_BUILD_UNIX={build_unix}");
    emit_linux_package_revision();

    // 上面两步不碰 tauri，两种形态都跑；下面按 `gui` feature 分开。
    #[cfg(feature = "gui")]
    gui_build();
    #[cfg(not(feature = "gui"))]
    host_build::run();
}

/// 图形版：tauri-build（资源、图标、版本信息）加链接器嵌入的应用 manifest。
#[cfg(feature = "gui")]
fn gui_build() {
    // Windows：应用 manifest（Common-Controls v6）改由链接器 `/MANIFEST:EMBED`
    // 嵌入，而不是 tauri-build 的资源文件——这样 `cargo test` 的单测二进制也带
    // 同一份 manifest（原因见 windows-app-manifest.xml）。`rustc-link-arg` 对
    // bin / test 目标都生效，rlib 不受影响。
    #[cfg(all(windows, target_env = "msvc"))]
    let attributes = {
        let manifest =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        // 主线程栈从默认 1 MB 提到 8 MB：debug 版 IPC 分发闭包
        // （command_registry::handler 的 closure）单帧约 840 KB，在主线程上叠几层
        // 就会栈溢出；release 版同一帧约 9.5 KB，不受影响。只作用于可执行文件。
        println!("cargo:rustc-link-arg-bins=/STACK:8388608");
        tauri_build::Attributes::new()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest())
    };
    #[cfg(not(all(windows, target_env = "msvc")))]
    let attributes = tauri_build::Attributes::new();

    if let Err(error) = tauri_build::try_build(attributes) {
        println!("{error:#}");
        std::process::exit(1);
    }
}

/// 把 Linux 包的修订号编进程序（所有目标都编，单测在 Windows 上也要用到这个值）。
/// 只有目标是 Linux 时才要求它是 1～2147483647 的十进制数：Windows 构建不读这个值，
/// 文件不在或内容不对都不影响 Windows。
fn emit_linux_package_revision() {
    let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(LINUX_PACKAGE_REVISION_FILE);
    println!("cargo:rerun-if-changed={}", file.display());
    let raw = std::fs::read_to_string(&file).unwrap_or_default();
    let revision = raw.trim();
    let target_is_linux = std::env::var(TARGET_OS_ENV).is_ok_and(|os| os == LINUX_TARGET_OS);
    if target_is_linux {
        let valid = !revision.starts_with('0')
            && revision.bytes().all(|byte| byte.is_ascii_digit())
            && revision.parse::<u32>().is_ok_and(|value| {
                (LINUX_PACKAGE_REVISION_MIN..=LINUX_PACKAGE_REVISION_MAX).contains(&value)
            });
        assert!(
            valid,
            "{LINUX_PACKAGE_REVISION_FILE} must hold one revision number in {LINUX_PACKAGE_REVISION_MIN}..={LINUX_PACKAGE_REVISION_MAX}"
        );
    }
    let printable = if revision.bytes().all(|byte| byte.is_ascii_digit()) {
        revision
    } else {
        ""
    };
    println!("cargo:rustc-env={LINUX_PACKAGE_REVISION_ENV}={printable}");
}

fn normalize_release_image_hosts(raw: &str) -> String {
    let hosts = raw
        .split(',')
        .map(|host| host.trim().to_ascii_lowercase())
        .filter(|host| !host.is_empty())
        .collect::<Vec<_>>();
    assert!(
        !hosts.is_empty()
            && hosts.iter().all(|host| {
                host.split('.').all(|label| {
                    !label.is_empty()
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                })
            }),
        "STABLEDGE_RELEASE_IMAGE_HOSTS must contain comma-separated exact DNS hostnames"
    );
    hosts.join(",")
}
