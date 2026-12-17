//! 终端版自检（`stabledge-tui --self-check`）宿主与客户端共用的约定。
//!
//! 客户端在系统临时目录下建隔离根（目录名以 [`SELF_CHECK_DIR_PREFIX`] 开头），带
//! `SELF_CHECK_HOST_ARG <隔离根>`（只能是第一、二个参数，不带 `--headless`）拉起宿主：纯终端宿主
//! `stabledge-host` 或图形版 `agent-desktop`。宿主把数据根放在 `<隔离根>/<DATA_DIR_NAME>`
//! （同宿主的 e2e 布局），桥文件在 [`bridge_file_in`]；两边都只用这个函数推路径，不各自拼。
//! 隔离根的创建、残留清理与删除都归客户端。
//!
//! 宿主只认目录名带 [`SELF_CHECK_DIR_PREFIX`] 的隔离根，防止误把正式数据根的上一级传进来。

use std::path::{Path, PathBuf};

use crate::host_runtime::BRIDGE_FILE;
use crate::layout::DATA_DIR_NAME;

/// 客户端拉起宿主做自检时带的参数，后面紧跟隔离根目录；只能是第一个参数。
pub const SELF_CHECK_HOST_ARG: &str = "--tui-self-check";
/// 自检隔离根的目录名前缀（客户端清理残留目录时也只认它）。
pub const SELF_CHECK_DIR_PREFIX: &str = "stabledge-tui-self-check-";

/// 隔离根 `base` 下宿主写桥文件的位置。
pub fn bridge_file_in(base: &Path) -> PathBuf {
    base.join(DATA_DIR_NAME).join(BRIDGE_FILE)
}

/// `base` 能不能当自检隔离根：目录名必须是 [`SELF_CHECK_DIR_PREFIX`] 加非空后缀（只看名字，不碰文件系统）。
pub fn is_self_check_root(base: &Path) -> bool {
    base.file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix(SELF_CHECK_DIR_PREFIX))
        .is_some_and(|rest| !rest.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_file_sits_in_the_data_dir_under_the_root() {
        let base = Path::new("tmp").join(format!("{SELF_CHECK_DIR_PREFIX}1-2"));
        assert_eq!(
            bridge_file_in(&base),
            base.join(DATA_DIR_NAME).join(BRIDGE_FILE)
        );
    }

    #[test]
    fn only_prefixed_dirs_are_self_check_roots() {
        let tmp = Path::new("tmp");
        let root = tmp.join(format!("{SELF_CHECK_DIR_PREFIX}42-1700000000000"));
        assert!(is_self_check_root(&root));
        assert!(!is_self_check_root(&tmp.join(SELF_CHECK_DIR_PREFIX)));
        assert!(!is_self_check_root(&tmp.join("AppData")));
        assert!(!is_self_check_root(Path::new("")));
    }
}
