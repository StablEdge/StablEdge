//! 应用数据这一类软保护根（[`ProductRootKind::AppData`]）从哪来。
//!
//! 名单统一取自 `storage::data_root`：数据根、Skill 快照基目录，Linux 上再加脚本调用临时目录的基目录；
//! e2e 覆盖生效时正式的那几处也在里面。第一项是当前数据根（`ProductScope::app_data_root` 取第一项）。

use super::ProductRootKind;
use crate::security::path_norm::norm;
use crate::storage::data_root::DataRoot;
use std::path::PathBuf;

pub(super) fn app_data_soft_roots(data_root: &DataRoot) -> Vec<(PathBuf, ProductRootKind)> {
    data_root
        .protected_app_data_roots()
        .iter()
        .map(|root| (norm(root), ProductRootKind::AppData))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{match_key, ProductScope};
    use super::*;

    /// 应用数据这一类软保护根取自数据根的名单，第一项是数据根。Linux 上名单里有脚本调用临时目录的
    /// 基目录，正在跑的调用的目录因此在文件路径和命令文本两路上都被拦；别的平台名单里没有它。
    #[test]
    fn app_data_soft_roots_follow_the_data_root_list() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let data_root = DataRoot::e2e(tmp.path());
        let call_dir = data_root
            .sandbox_tmp_base()
            .expect("local app dir")
            .join("call-0123456789ab");
        std::fs::create_dir_all(&call_dir).unwrap();
        std::fs::create_dir_all(&data_root.config_dir).unwrap();

        let soft = app_data_soft_roots(&data_root);
        assert_eq!(
            soft.first(),
            Some(&(norm(&data_root.config_dir), ProductRootKind::AppData))
        );
        assert!(soft
            .iter()
            .all(|(_, kind)| *kind == ProductRootKind::AppData));
        let scope = ProductScope::from_roots(Vec::new(), soft);
        let call_dir = norm(&call_dir);
        let on_linux = cfg!(target_os = "linux");

        assert_eq!(
            scope
                .blocking_root_kind(&call_dir.join("out.txt"))
                .map(|(_, kind)| kind),
            on_linux.then_some(ProductRootKind::AppData)
        );
        let read_it = format!("cat {}\\out.txt", match_key(&call_dir));
        assert_eq!(
            scope.command_blocking_root(&read_it, &[]).is_some(),
            on_linux
        );
        let user_db = norm(&data_root.config_dir).join("user.db");
        assert!(scope.blocking_root_kind(&user_db).is_some());
    }
}
