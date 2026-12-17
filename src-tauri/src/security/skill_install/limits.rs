//! Skill 安装 staging 阶段的容量上限。
//!
//! 本地安装（目录 / zip / 网址）与企业同步下行（UB 整包）共用同一套解包与校验逻辑，
//! 只是上限不同：企业包已经过 UB `package_reader` 校验（256 MiB / 单文件 128 MiB /
//! 50000 个文件，文件数 Q-77 起与本地同档），本机不能比 UB 更严，否则 UB 接受的包在桌面端
//! 永远装不上。
//!
//! 市场安装（`commands::skills::zip_atomic`）与 skills.sh 第三方安装也用 [`StagingLimits::LOCAL_INSTALL`]
//! （Q136-A7）：它们和本地安装一样是用户发起、来源不受企业管控的普通 Skill 包。

use crate::security::archive_extract::{ExtractLimits, DEFAULT_MAX_COMPRESSION_RATIO};

const MIB: u64 = 1024 * 1024;

/// Skill 包的普通文件数 / zip 条目数上限（Q-75）：大型 Skill（如 ppt master）约 1.2 万个文件。
pub const SKILL_MAX_FILES: usize = 50_000;
/// 本地与第三方安装的压缩包字节上限（Q-75）。
pub const SKILL_MAX_ARCHIVE_BYTES: u64 = 512 * MIB;
/// 本地与第三方安装的解包后总字节上限（Q-75）。
pub const SKILL_MAX_EXPANDED_BYTES: u64 = 1024 * MIB;
/// 单个普通文件的字节上限（Q-75；与企业同步预设同档）。
pub const SKILL_MAX_SINGLE_FILE_BYTES: u64 = 128 * MIB;

/// staging 检查用的一组上限。所有比较都是「超过才拒」：恰好等于上限放行。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StagingLimits {
    /// zip 条目数（目录条目也计入）；目录复制时只数普通文件。
    pub max_files: usize,
    /// 压缩包本身的字节数（本地 zip 文件大小 / 网址下载体积 / 内存 zip 长度）。
    pub max_archive_bytes: u64,
    /// 解包或复制后所有普通文件的总字节数。
    pub max_expanded_bytes: u64,
    /// 单个普通文件解包后的字节数。
    pub max_single_file_bytes: u64,
    /// 单条目「解出字节 / 压缩字节」上限；`None` 不检查。
    pub max_compression_ratio: Option<u64>,
}

impl StagingLimits {
    /// 用户在本机发起的安装：本地目录、本地 zip、HTTPS 归档、GitHub 仓库。
    pub const LOCAL_INSTALL: Self = Self {
        max_files: SKILL_MAX_FILES,
        max_archive_bytes: SKILL_MAX_ARCHIVE_BYTES,
        max_expanded_bytes: SKILL_MAX_EXPANDED_BYTES,
        max_single_file_bytes: SKILL_MAX_SINGLE_FILE_BYTES,
        max_compression_ratio: Some(DEFAULT_MAX_COMPRESSION_RATIO),
    };

    /// skills.sh 第三方安装：下载的是整个 GitHub 仓库的 zipball，只解出其中一个 Skill 目录。
    /// Q-75 起整包上限与 [`Self::LOCAL_INSTALL`] 同为 512 MiB，条目数 / 单文件 / 总量 / 压缩比
    /// 也沿用它；只解出选中目录，其余条目不落盘。保留独立预设，便于以后单独调整。
    pub const THIRDPARTY_REPO: Self = Self::LOCAL_INSTALL;

    /// 企业 readable 整包下行：与 UB `package_reader` 对齐。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ENTERPRISE_SYNC: Self = Self {
        max_files: SKILL_MAX_FILES,
        max_archive_bytes: 256 * MIB,
        max_expanded_bytes: 256 * MIB,
        max_single_file_bytes: 128 * MIB,
        // 企业下行暂不加压缩比，待单独评估（Q136-A7）；总量与单文件仍按实际写出字节计。
        max_compression_ratio: None,
    };

    /// 换算成共享解包核心的上限：zip 条目数沿用 `max_files`。
    pub fn extract_limits(&self) -> ExtractLimits {
        ExtractLimits {
            max_entries: self.max_files,
            max_archive_bytes: self.max_archive_bytes,
            max_expanded_bytes: self.max_expanded_bytes,
            max_single_file_bytes: self.max_single_file_bytes,
            max_compression_ratio: self.max_compression_ratio,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_install_preset_is_512_1024_128_mib_and_50000_files() {
        let limits = StagingLimits::LOCAL_INSTALL;
        assert_eq!(limits.max_files, 50_000);
        assert_eq!(limits.max_archive_bytes, 512 * 1024 * 1024);
        assert_eq!(limits.max_expanded_bytes, 1024 * 1024 * 1024);
        assert_eq!(limits.max_single_file_bytes, 128 * 1024 * 1024);
        assert_eq!(limits.max_compression_ratio, Some(200));
    }

    #[test]
    fn enterprise_sync_preset_is_256_256_128_mib_and_50000_files() {
        let limits = StagingLimits::ENTERPRISE_SYNC;
        assert_eq!(limits.max_files, 50_000);
        assert_eq!(limits.max_archive_bytes, 256 * 1024 * 1024);
        assert_eq!(limits.max_expanded_bytes, 256 * 1024 * 1024);
        assert_eq!(limits.max_single_file_bytes, 128 * 1024 * 1024);
        assert_eq!(limits.max_compression_ratio, None);
    }

    #[test]
    fn thirdparty_repo_preset_matches_local_install() {
        let limits = StagingLimits::THIRDPARTY_REPO;
        assert_eq!(limits.max_archive_bytes, 512 * 1024 * 1024);
        assert_eq!(limits, StagingLimits::LOCAL_INSTALL);
    }
}
