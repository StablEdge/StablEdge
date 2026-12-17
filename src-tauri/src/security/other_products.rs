//! 其他形态的产品目录：对本形态是**硬保护**，任何白名单、模式授予都不能解除。
//!
//! 同一台机器可能同时装着团队版、内部版和 StablEdge Me，它们的数据目录是 `%APPDATA%` 与
//! `%LOCALAPPDATA%` 下的同级目录。Agent 不该读到另一个形态的登录凭据、数据库与插件数据。
//! 名单取 [`crate::flavor::OTHER_PRODUCT_DIRS`]；默认形态为空，行为与 domode 一致。

use std::path::{Path, PathBuf};

use crate::security::path_norm::norm;

/// 其他形态的产品目录（已规范化），并进 `ProductScope` 的硬保护。
pub(crate) fn hard_roots() -> Vec<PathBuf> {
    let data_root = crate::storage::data_root::current();
    let parents = [
        crate::storage::data_root::config_dir()
            .parent()
            .map(Path::to_path_buf),
        data_root
            .local_app_dir()
            .and_then(|dir| dir.parent().map(Path::to_path_buf)),
    ];
    roots_under(
        parents.into_iter().flatten(),
        crate::flavor::OTHER_PRODUCT_DIRS,
    )
}

fn roots_under(parents: impl Iterator<Item = PathBuf>, names: &[&str]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for parent in parents {
        for name in names {
            let root = norm(&parent.join(name));
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_parent_gets_every_other_product_dir() {
        let parents = [PathBuf::from("/roaming"), PathBuf::from("/local")];
        let roots = roots_under(parents.into_iter(), &["StablEdge", "StablEdge Internal"]);
        assert_eq!(roots.len(), 4);
        assert!(roots.contains(&norm(Path::new("/local/StablEdge Internal"))));
    }

    #[test]
    fn own_product_dir_is_never_a_hard_root() {
        let own = crate::flavor::PRODUCT_DIR;
        assert!(hard_roots()
            .iter()
            .all(|root| root.file_name().and_then(|name| name.to_str()) != Some(own)));
    }

    #[cfg(not(feature = "me"))]
    #[test]
    fn default_tier_adds_no_hard_roots() {
        assert!(hard_roots().is_empty());
    }
}
