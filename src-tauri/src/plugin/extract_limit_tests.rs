//! 插件包解包上限（Q136-A7）：zip 现场构造，内容为占位字节。

use super::installer::{extract, InstallError};
use crate::security::archive_extract::test_support::{
    build_zip, forge_declared_size, zeros_entry, MIB,
};
use zip::CompressionMethod;

#[test]
fn normal_plugin_package_extracts() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = build_zip(
        &[
            ("plugin.json", b"{}".to_vec()),
            ("assets/", Vec::new()),
            ("assets/a.txt", b"placeholder".to_vec()),
        ],
        CompressionMethod::Deflated,
    );
    extract(&bytes, &out).expect("small package extracts");
    assert_eq!(
        std::fs::read(out.join("assets").join("a.txt")).expect("extracted"),
        b"placeholder"
    );
}

#[test]
fn high_ratio_plugin_package_is_rejected_without_leftovers() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = build_zip(&[("bomb.bin", zeros_entry())], CompressionMethod::Deflated);
    assert!(matches!(
        extract(&bytes, &out),
        Err(InstallError::PackageTooLarge)
    ));
    assert!(!out.exists());
}

/// 声明 size=0 的虚报条目：原实现按声明累加总量、`io::copy` 不限长，这里按实际字节拦截。
#[test]
fn under_declared_plugin_entry_is_rejected_by_written_bytes() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let mut bytes = build_zip(&[("bomb.bin", zeros_entry())], CompressionMethod::Deflated);
    forge_declared_size(&mut bytes, 0);
    assert!(matches!(
        extract(&bytes, &out),
        Err(InstallError::PackageTooLarge)
    ));
    assert!(!out.exists());
}

#[test]
fn plugin_path_traversal_is_invalid_package() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = build_zip(
        &[("../escape.txt", vec![b'x'; MIB / 1024])],
        CompressionMethod::Stored,
    );
    assert!(matches!(
        extract(&bytes, &out),
        Err(InstallError::InvalidPackage)
    ));
    assert!(!out.exists());
    assert!(!temp.path().join("escape.txt").exists());
}
