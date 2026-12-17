//! `fallback_models_store` 的单元测试（经 `#[path]` 挂在主文件的 `mod tests` 下）。

use super::*;
use tempfile::tempdir;

fn keys(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

#[test]
fn normalize_trims_drops_auto_and_duplicates() {
    assert_eq!(
        normalize(&keys(&[
            " vendor/a ",
            "auto",
            "AUTO",
            "",
            "vendor/a",
            "vendor/b"
        ])),
        keys(&["vendor/a", "vendor/b"])
    );
    let long: Vec<String> = (0..MAX_FALLBACK_CHAIN_LENGTH + 3)
        .map(|i| format!("vendor/m{i}"))
        .collect();
    assert_eq!(normalize(&long).len(), MAX_FALLBACK_CHAIN_LENGTH);
}

#[test]
fn never_stored_is_none_and_an_empty_chain_is_kept() {
    let root = tempdir().unwrap();
    assert_eq!(stored_fallback_models(root.path()).unwrap(), None);

    store_fallback_models(root.path(), &keys(&["vendor/a", "vendor/b"])).unwrap();
    assert_eq!(
        stored_fallback_models(root.path()).unwrap(),
        Some(keys(&["vendor/a", "vendor/b"]))
    );

    // 用户清空：存空链，之后不再当成「没迁移」。
    store_fallback_models(root.path(), &[]).unwrap();
    assert_eq!(
        stored_fallback_models(root.path()).unwrap(),
        Some(Vec::new())
    );
}

#[tokio::test]
async fn nothing_stored_means_nothing_to_restore() {
    let root = tempdir().unwrap();
    // 端口不会被连：没存过就直接返回。
    assert!(!restore_on_sidecar_start(1, root.path()).await);
    store_fallback_models(root.path(), &[]).unwrap();
    assert!(!restore_on_sidecar_start(1, root.path()).await);
}
