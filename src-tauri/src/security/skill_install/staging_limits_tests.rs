//! 解包上限预设的对照用例（Q136-A7）：本地安装与企业同步预设的差异、按实际写出字节计量、
//! 压缩比上限。zip 全部现场构造；共用 `staging_tests.rs` 的构造与解包辅助函数。

use super::tests::{extract_archive_bytes, extract_tiny, sized_zip, LOCAL};
use super::*;
use crate::security::archive_extract::test_support::{build_zip, forge_declared_size, zeros_entry};

const MIB: u64 = 1024 * 1024;

/// 按 1 字节 = 1 MiB 缩小预设的字节上限，文件数不变。缩小后的「整包上限」放不下 zip 头，
/// 所以解包侧用例把它放开；压缩包大小由 scaled_archive_byte_limit_* 单独覆盖。
fn scaled(limits: StagingLimits) -> StagingLimits {
    StagingLimits {
        max_files: limits.max_files,
        max_archive_bytes: u64::MAX,
        max_expanded_bytes: limits.max_expanded_bytes / MIB,
        max_single_file_bytes: limits.max_single_file_bytes / MIB,
        max_compression_ratio: limits.max_compression_ratio,
    }
}

/// Q-75 起本地解包总量 1024 MiB、企业仍 256 MiB：缩小后 257 字节的包本地放行、企业拒。
#[test]
fn package_over_enterprise_total_is_accepted_locally_but_rejected_by_enterprise_sync() {
    let local = scaled(StagingLimits::LOCAL_INSTALL);
    let enterprise = scaled(StagingLimits::ENTERPRISE_SYNC);
    assert_eq!(local.max_expanded_bytes, 1024);
    assert_eq!(enterprise.max_expanded_bytes, 256);
    let package = sized_zip(&[100, 100, 57]);
    extract_tiny(&package, local).expect("local accepts 257 MiB-equivalent");
    assert!(matches!(
        extract_tiny(&package, enterprise),
        Err(SkillInstallError::ExpandedSizeTooLarge)
    ));
}

/// 每套预设的边界：单文件、解包总量按 MiB 缩小，文件数注入 3；都是等于放行、超 1 拒绝。
fn assert_preset_boundaries(preset: StagingLimits) {
    let limits = scaled(preset);
    let single = limits.max_single_file_bytes as usize;
    extract_tiny(&sized_zip(&[single]), limits).expect("single file equal to limit fits");
    assert!(matches!(
        extract_tiny(&sized_zip(&[single + 1]), limits),
        Err(SkillInstallError::FileTooLarge)
    ));
    let chunks = (limits.max_expanded_bytes / limits.max_single_file_bytes) as usize;
    let exact = vec![single; chunks];
    extract_tiny(&sized_zip(&exact), limits).expect("total equal to limit fits");
    let mut over = exact;
    over.push(1);
    assert!(matches!(
        extract_tiny(&sized_zip(&over), limits),
        Err(SkillInstallError::ExpandedSizeTooLarge)
    ));
    let few = StagingLimits {
        max_files: 3,
        ..limits
    };
    extract_tiny(&sized_zip(&[1, 1, 1]), few).expect("file count equal to limit fits");
    assert!(matches!(
        extract_tiny(&sized_zip(&[1, 1, 1, 1]), few),
        Err(SkillInstallError::TooManyFiles)
    ));
}

#[test]
fn local_install_preset_boundaries() {
    assert_preset_boundaries(StagingLimits::LOCAL_INSTALL);
}

#[test]
fn thirdparty_repo_preset_boundaries() {
    assert_preset_boundaries(StagingLimits::THIRDPARTY_REPO);
}

#[test]
fn enterprise_sync_preset_boundaries() {
    assert_preset_boundaries(StagingLimits::ENTERPRISE_SYNC);
}

/// 企业同步预设不限压缩比，但解包总量按实际写出字节计：声明 size=0 的虚报包仍被拒且不留残留。
#[test]
fn enterprise_sync_counts_written_bytes_even_when_declared_size_is_zero() {
    let enterprise = StagingLimits {
        max_archive_bytes: u64::MAX,
        max_expanded_bytes: 10,
        max_single_file_bytes: 8,
        ..StagingLimits::ENTERPRISE_SYNC
    };
    assert!(enterprise.max_compression_ratio.is_none());
    let mut bytes = sized_zip(&[6, 6]);
    forge_declared_size(&mut bytes, 0);
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    assert!(matches!(
        extract_archive_bytes(&bytes, &out, enterprise),
        Err(SkillInstallError::ExpandedSizeTooLarge)
    ));
    assert!(!out.exists());
}

#[test]
fn local_install_rejects_high_compression_ratio() {
    let bytes = build_zip(
        &[("zeros.bin", zeros_entry())],
        zip::CompressionMethod::Deflated,
    );
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    assert!(matches!(
        extract_archive_bytes(&bytes, &out, LOCAL),
        Err(SkillInstallError::CompressionRatioTooHigh)
    ));
    assert!(!out.exists());
}
