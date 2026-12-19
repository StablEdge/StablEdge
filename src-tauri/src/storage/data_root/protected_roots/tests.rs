//! 沙箱那份名单（`sandbox_protected_app_data_roots`）和产品目录保护那份的出入。

use super::super::DataRoot;

/// 产品目录保护那一份原样在前（第一项还是数据根），Linux 上末尾多一处整个本机应用目录，别的平台一样长。
/// 产品目录保护里没有本机应用目录：辅助进程的解包目录在它里面，Agent 的文件工具要读。
#[test]
fn sandbox_list_adds_the_whole_local_app_dir_on_linux_only() {
    let tmp = tempfile::tempdir().unwrap();
    let root = DataRoot::e2e(tmp.path());
    let local = root.local_app_dir().expect("local app dir");
    let product = root.protected_app_data_roots();
    let sandbox = root.sandbox_protected_app_data_roots();

    assert!(!product.contains(&local));
    assert_eq!(sandbox.first(), Some(&root.config_dir));
    let (kept, added) = sandbox.split_at(product.len());
    assert_eq!(kept, product.as_slice());
    let expected_added = if cfg!(target_os = "linux") {
        vec![local]
    } else {
        Vec::new()
    };
    assert_eq!(added, expected_added.as_slice());
}
