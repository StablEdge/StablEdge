//! Linux 上认哪些纯终端宿主名（`spawn::host_search` 的 Linux 那一支，按顺序找）。
//!
//! - 装成 deb / rpm：宿主是 `<flavor::LINUX_PACKAGE>-host`（官方版 `stabledge-host`，Me
//!   `stabledge-me-host`；出包脚本 `scripts/linux/linux-product.mjs` 的 `layoutOf` 里 `hostName`）。
//!   排第一，`cli.flavorMismatch` 报给用户的宿主名就是它；
//! - 开发构建：cargo 的 bin 名 `stabledge-host`（[`super::HEADLESS_HOST_NAME`]），排在后面；
//!   官方版两个同名，只留一个。
//!
//! Linux 从不退到图形版，那一位在 `spawn.rs` 里用 cfg 写死，不在这里。

use crate::flavor::LINUX_PACKAGE;

/// 装成包时宿主名比包名多的后缀（出包脚本 `layoutOf` 的 `hostName`）。
const PACKAGED_HOST_SUFFIX: &str = "-host";

pub(super) fn terminal_host_names() -> Vec<String> {
    names_for(LINUX_PACKAGE)
}

/// 由包名排出名单（纯函数，单测两种形态都测）。
fn names_for(package: &str) -> Vec<String> {
    let packaged = format!("{package}{PACKAGED_HOST_SUFFIX}");
    let dev = super::HEADLESS_HOST_NAME;
    if packaged == dev {
        vec![packaged]
    } else {
        vec![packaged, dev.to_owned()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_keeps_a_single_name() {
        assert_eq!(names_for("stabledge"), vec!["stabledge-host".to_owned()]);
    }

    #[test]
    fn me_puts_the_packaged_host_first() {
        assert_eq!(
            names_for("stabledge-me"),
            vec!["stabledge-me-host".to_owned(), "stabledge-host".to_owned()]
        );
    }

    #[test]
    fn current_flavor_starts_with_the_packaged_host() {
        let names = terminal_host_names();
        assert_eq!(names[0], format!("{LINUX_PACKAGE}{PACKAGED_HOST_SUFFIX}"));
        assert!(names
            .iter()
            .any(|name| name == super::super::HEADLESS_HOST_NAME));
    }
}
