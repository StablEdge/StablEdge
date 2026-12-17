//! Linux 正式包的包名和由它推出的安装路径，集中在一处。
//!
//! 默认是官方版（包名 `stabledge`）；feature `me` 是个人版 StablEdge Me（包名 `stabledge-me`）。两个包要能
//! 同机并存，所以 Me 装进系统的每一个路径都由包名推出、和官方包一个也不重。出包脚本里同一套规则在
//! `scripts/linux/linux-product.mjs` 的 `layoutOf`，前端在 `src/platform/linuxPackageLayout.ts`，
//! 由 `scripts/linux/linux-product.test.mjs` 三处比对。
//!
//! 辅助程序：包里是「包名-<名字>」，开发构建里是冻结出来的名字（Me 冻结出来的带 `-me` 后缀）。
//! 沙箱启动器的 cargo 产物名、`--version` 行、报错前缀是启动器契约，各形态都一样，不在这里。
// 整组布局一起导出；非 Linux 平台、纯终端宿主只用到其中一部分（和原来各处的 cfg_attr 同一个理由）。
#![allow(dead_code)]

// 形态字面量（包名、冻结后缀、辅助程序通用名）只写在 `flavor.rs`，这里按名字转一下。
macro_rules! linux_pkg {
    () => {
        crate::flavor::flavor_literal!(linux_package)
    };
}
/// 冻结出来的辅助程序名比通用名多的后缀（python/build.py 按形态起名）。
macro_rules! frozen_suffix {
    () => {
        crate::flavor::flavor_literal!(frozen_suffix)
    };
}
/// 辅助程序未安装时文件名带的目标三元组后缀（Linux 只出 x86_64）。
macro_rules! linux_triple {
    () => {
        "-x86_64-unknown-linux-gnu"
    };
}
macro_rules! sidecar {
    () => {
        crate::flavor::helper_base!(sidecar)
    };
}
macro_rules! connector {
    () => {
        crate::flavor::helper_base!(connector)
    };
}

/// 包名，同时是 `productName`（桌面入口文件名 `<包名>.desktop` 也按它起）。
pub(crate) const PACKAGE_NAME: &str = linux_pkg!();
/// 主程序名（`mainBinaryName`）：桌面入口的 Exec、图标名、StartupWMClass 都按它起。
pub(crate) const MAIN_PROGRAM: &str = concat!(linux_pkg!(), "-desktop");
/// 冻结出来的辅助程序名比通用名多的后缀。
pub(crate) const FROZEN_SUFFIX: &str = frozen_suffix!();

/// 辅助程序的四个名字：开发构建（冻结出来的名字）和正式包，各有去掉、带着三元组两种。
pub(crate) const SIDECAR_FROZEN: &str = concat!(sidecar!(), frozen_suffix!());
pub(crate) const SIDECAR_FROZEN_TRIPLE: &str =
    concat!(sidecar!(), frozen_suffix!(), linux_triple!());
pub(crate) const SIDECAR_RELEASE: &str = concat!(linux_pkg!(), "-", sidecar!());
pub(crate) const SIDECAR_RELEASE_TRIPLE: &str =
    concat!(linux_pkg!(), "-", sidecar!(), linux_triple!());
pub(crate) const CONNECTOR_FROZEN: &str = concat!(connector!(), frozen_suffix!());
pub(crate) const CONNECTOR_FROZEN_TRIPLE: &str =
    concat!(connector!(), frozen_suffix!(), linux_triple!());
pub(crate) const CONNECTOR_RELEASE: &str = concat!(linux_pkg!(), "-", connector!());
pub(crate) const CONNECTOR_RELEASE_TRIPLE: &str =
    concat!(linux_pkg!(), "-", connector!(), linux_triple!());

/// 沙箱启动器装在这里（包里带，不提供改路径的开关）。
pub(crate) const SANDBOX_LAUNCHER: &str = concat!("/usr/bin/", linux_pkg!(), "-sandbox");
/// AppArmor 配置的四样东西：放到位的配置、停用它的链接、包里带的那份、升级时另存的包里新版。
pub(crate) const APPARMOR_PROFILE: &str = concat!("/etc/apparmor.d/", linux_pkg!(), "-sandbox");
pub(crate) const APPARMOR_DISABLE_LINK: &str =
    concat!("/etc/apparmor.d/disable/", linux_pkg!(), "-sandbox");
pub(crate) const APPARMOR_PACKAGED: &str = concat!(
    "/usr/share/",
    linux_pkg!(),
    "/apparmor/",
    linux_pkg!(),
    "-sandbox"
);
pub(crate) const APPARMOR_SAVED_PACKAGED: &str =
    concat!("/etc/apparmor.d/", linux_pkg!(), "-sandbox.dpkg-dist");
/// 纯终端包的包型标记文件（出包脚本的 `PACKAGE_KIND_FILE`，内容是 `deb` / `rpm`）；图形包不带它。
pub(crate) const PACKAGE_KIND_FILE: &str = concat!("/usr/lib/", linux_pkg!(), "/package-kind");
/// 更新安装小程序（root，755）。不在就是这个构建没开应用内更新。
pub(crate) const UPDATE_HELPER: &str = concat!(
    "/usr/libexec/",
    linux_pkg!(),
    "/",
    linux_pkg!(),
    "-update-helper"
);

#[cfg(test)]
mod tests {
    use super::*;

    const TRIPLE: &str = linux_triple!();

    #[test]
    fn every_path_is_derived_from_the_package_name() {
        let pkg_dir = format!("/{PACKAGE_NAME}/");
        let pkg_file = format!("/{PACKAGE_NAME}-");
        for path in [
            SANDBOX_LAUNCHER,
            APPARMOR_PROFILE,
            APPARMOR_DISABLE_LINK,
            APPARMOR_PACKAGED,
            APPARMOR_SAVED_PACKAGED,
            UPDATE_HELPER,
            PACKAGE_KIND_FILE,
        ] {
            assert!(
                path.contains(&pkg_dir) || path.contains(&pkg_file),
                "{path}"
            );
        }
        assert_eq!(MAIN_PROGRAM, format!("{PACKAGE_NAME}-desktop"));
    }

    #[test]
    fn helper_names_follow_the_frozen_and_release_rules() {
        for (frozen, frozen_triple, release, release_triple) in [
            (
                SIDECAR_FROZEN,
                SIDECAR_FROZEN_TRIPLE,
                SIDECAR_RELEASE,
                SIDECAR_RELEASE_TRIPLE,
            ),
            (
                CONNECTOR_FROZEN,
                CONNECTOR_FROZEN_TRIPLE,
                CONNECTOR_RELEASE,
                CONNECTOR_RELEASE_TRIPLE,
            ),
        ] {
            assert_eq!(frozen_triple, format!("{frozen}{TRIPLE}"));
            assert_eq!(release_triple, format!("{release}{TRIPLE}"));
            let base = frozen.strip_suffix(FROZEN_SUFFIX).unwrap();
            assert_eq!(release, format!("{PACKAGE_NAME}-{base}"));
        }
    }

    #[test]
    #[cfg(not(feature = "me"))]
    fn official_layout_is_locked() {
        assert_eq!(PACKAGE_NAME, "stabledge");
        assert_eq!(SANDBOX_LAUNCHER, "/usr/bin/stabledge-sandbox");
        assert_eq!(PACKAGE_KIND_FILE, "/usr/lib/stabledge/package-kind");
        assert_eq!(
            APPARMOR_PACKAGED,
            "/usr/share/stabledge/apparmor/stabledge-sandbox"
        );
        assert_eq!(
            UPDATE_HELPER,
            "/usr/libexec/stabledge/stabledge-update-helper"
        );
        assert_eq!(SIDECAR_FROZEN, "agent-sidecar");
    }

    #[test]
    #[cfg(feature = "me")]
    fn me_layout_is_locked() {
        assert_eq!(PACKAGE_NAME, "stabledge-me");
        assert_eq!(SANDBOX_LAUNCHER, "/usr/bin/stabledge-me-sandbox");
        assert_eq!(PACKAGE_KIND_FILE, "/usr/lib/stabledge-me/package-kind");
        assert_eq!(
            APPARMOR_PACKAGED,
            "/usr/share/stabledge-me/apparmor/stabledge-me-sandbox"
        );
        assert_eq!(
            UPDATE_HELPER,
            "/usr/libexec/stabledge-me/stabledge-me-update-helper"
        );
        assert_eq!(SIDECAR_FROZEN, "agent-sidecar-me");
        assert_eq!(SIDECAR_RELEASE, "stabledge-me-agent-sidecar");
    }
}
