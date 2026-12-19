//! 外挂辅助程序（sidecar / connector）的文件名与 Linux 正式包的产品名，集中在一处。
//!
//! Linux 正式包经 `tauri.linux-release.conf.json` 改名：包名是 `stabledge`，主程序是
//! `/usr/bin/stabledge-desktop`（Q-321 甲：`/usr/bin/stabledge` 让给命令行小程序），
//! 辅助程序装成 `/usr/bin/stabledge-*`。开发构建不传这份配置，`src-tauri/binaries/` 与
//! `target/debug/` 里仍是旧名字，所以 Linux debug 新旧都认、新名字在前。
//! Linux release 只认新名字：`/usr/bin/agent-sidecar` 这类通用名可能是别的软件包装的，
//! 不能当成自己的辅助程序去执行。Windows / macOS 不改名，名字与改名前逐项相同。
//! 规则本体取平台与构建形态做参数，任何平台上的单测都能覆盖 Linux 两个分支。

/// 一个辅助程序的两种文件名。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BinNames {
    /// Tauri 安装时剥掉 `-<target triple>` 后的名字。
    pub(crate) plain: &'static str,
    /// 保留三元组后缀的名字（开发构建与未安装的产物）。
    pub(crate) triple: &'static str,
}

/// 一个辅助程序在各平台、各构建形态下可能用到的名字。
#[derive(Debug)]
pub(crate) struct HelperBin {
    /// 当前编译平台改名前的名字；Linux 上与 `linux_legacy` 相同。
    host: BinNames,
    /// Linux 开发构建里的旧名字。
    linux_legacy: BinNames,
    /// Linux 正式包里的名字，与 `tauri.linux-release.conf.json` 的 externalBin 一致。
    linux_release: BinNames,
}

/// Linux 正式包的包名，同时是 `productName`（桌面入口文件名 `<包名>.desktop` 也按它起）。
/// 官方版 `stabledge`，feature `me` 是 `stabledge-me`（`crate::linux_package_layout`）。
pub(crate) const LINUX_PACKAGE_NAME: &str = crate::linux_package_layout::PACKAGE_NAME;
/// Linux 正式包的主程序名（`mainBinaryName`）：桌面入口的 Exec、图标名、StartupWMClass 都按它起。
/// 运行时只在 Linux 图形版里用（取不到自己的文件名时兜底）。
#[cfg_attr(not(all(target_os = "linux", feature = "gui")), allow(dead_code))]
pub(crate) const LINUX_MAIN_PROGRAM: &str = crate::linux_package_layout::MAIN_PROGRAM;
/// 对外显示的产品名：读品牌生成物，不写字面量（check:brand）；Me 取形态自己的显示名。
#[cfg(not(feature = "me"))]
pub(crate) const PRODUCT_DISPLAY_NAME: &str = crate::brand::DISPLAY_NAME;
#[cfg(feature = "me")]
pub(crate) const PRODUCT_DISPLAY_NAME: &str = crate::product::DISPLAY_NAME;

// Windows / macOS 的名字按形态取 externalBin 的词干（等于 `product::SIDECAR_BIN_STEM` 等，单测核对）。
// concat! 只收字面量，所以从 `flavor` 的字面量宏拼：通用名 + 冻结后缀。
#[cfg(any(target_os = "windows", target_os = "macos"))]
macro_rules! sidecar_stem {
    () => {
        concat!(
            crate::flavor::helper_base!(sidecar),
            crate::flavor::flavor_literal!(frozen_suffix)
        )
    };
}
#[cfg(any(target_os = "windows", target_os = "macos"))]
macro_rules! connector_stem {
    () => {
        concat!(
            crate::flavor::helper_base!(connector),
            crate::flavor::flavor_literal!(frozen_suffix)
        )
    };
}

// Linux 的四组名字按形态从包名推出（Me 开发构建里是 agent-sidecar-me 这样的冻结名）。
const SIDECAR_LINUX_LEGACY: BinNames = BinNames {
    plain: crate::linux_package_layout::SIDECAR_FROZEN,
    triple: crate::linux_package_layout::SIDECAR_FROZEN_TRIPLE,
};
const CONNECTOR_LINUX_LEGACY: BinNames = BinNames {
    plain: crate::linux_package_layout::CONNECTOR_FROZEN,
    triple: crate::linux_package_layout::CONNECTOR_FROZEN_TRIPLE,
};
const SIDECAR_LINUX_RELEASE: BinNames = BinNames {
    plain: crate::linux_package_layout::SIDECAR_RELEASE,
    triple: crate::linux_package_layout::SIDECAR_RELEASE_TRIPLE,
};
const CONNECTOR_LINUX_RELEASE: BinNames = BinNames {
    plain: crate::linux_package_layout::CONNECTOR_RELEASE,
    triple: crate::linux_package_layout::CONNECTOR_RELEASE_TRIPLE,
};

#[cfg(target_os = "windows")]
const SIDECAR_HOST: BinNames = BinNames {
    plain: concat!(sidecar_stem!(), ".exe"),
    triple: concat!(sidecar_stem!(), "-x86_64-pc-windows-msvc.exe"),
};
#[cfg(target_os = "windows")]
const CONNECTOR_HOST: BinNames = BinNames {
    plain: concat!(connector_stem!(), ".exe"),
    triple: concat!(connector_stem!(), "-x86_64-pc-windows-msvc.exe"),
};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const SIDECAR_HOST: BinNames = BinNames {
    plain: sidecar_stem!(),
    triple: concat!(sidecar_stem!(), "-aarch64-apple-darwin"),
};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const CONNECTOR_HOST: BinNames = BinNames {
    plain: connector_stem!(),
    triple: concat!(connector_stem!(), "-aarch64-apple-darwin"),
};
#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
const SIDECAR_HOST: BinNames = BinNames {
    plain: sidecar_stem!(),
    triple: concat!(sidecar_stem!(), "-x86_64-apple-darwin"),
};
#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
const CONNECTOR_HOST: BinNames = BinNames {
    plain: connector_stem!(),
    triple: concat!(connector_stem!(), "-x86_64-apple-darwin"),
};
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const SIDECAR_HOST: BinNames = SIDECAR_LINUX_LEGACY;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const CONNECTOR_HOST: BinNames = CONNECTOR_LINUX_LEGACY;

/// Python sidecar（PyInstaller 冻结包）。
pub(crate) const SIDECAR: HelperBin = HelperBin {
    host: SIDECAR_HOST,
    linux_legacy: SIDECAR_LINUX_LEGACY,
    linux_release: SIDECAR_LINUX_RELEASE,
};
/// 渠道连接器。
pub(crate) const CONNECTOR: HelperBin = HelperBin {
    host: CONNECTOR_HOST,
    linux_legacy: CONNECTOR_LINUX_LEGACY,
    linux_release: CONNECTOR_LINUX_RELEASE,
};

/// 按优先级列出要认的名字组；调用方在每组内按自己的目录顺序探查。
fn candidate_names(bin: &HelperBin, is_linux: bool, is_debug: bool) -> Vec<BinNames> {
    if !is_linux {
        return vec![bin.host];
    }
    if is_debug {
        vec![bin.linux_release, bin.linux_legacy]
    } else {
        vec![bin.linux_release]
    }
}

/// 当前构建的名字组；sidecar 查找、资源检查与 connector 启动共用这一处。
pub(crate) fn current_names(bin: &HelperBin) -> Vec<BinNames> {
    candidate_names(bin, cfg!(target_os = "linux"), cfg!(debug_assertions))
}

/// Tauri 给的应用名转成对外显示的产品名：Linux 正式包的 productName 是小写包名，
/// 关于页、诊断包、配对设备名仍要显示产品名；其他 flavor 的名字原样保留。
pub(crate) fn display_product_name(tauri_name: &str) -> &str {
    if tauri_name == LINUX_PACKAGE_NAME {
        PRODUCT_DISPLAY_NAME
    } else {
        tauri_name
    }
}

#[cfg(test)]
#[path = "bin_names_tests.rs"]
mod tests;
