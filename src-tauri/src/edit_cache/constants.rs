//! `.cache` 改前副本域的常量（零魔法值，见 `docs/工程化强制性要求.md` §1.2）。

use std::time::Duration;

/// `{user_root}/cache/edits` 下的二级段：按 thread 隔离改前副本。
pub const EDITS_SUBDIR: &str = "edits";

/// 本对话首次改写前的内容，作为改动汇总的对比基线；"保留"或"撤销"后清除。
pub const BASELINE_FILE: &str = "baseline.snap";
/// 本对话首次写入时文件尚不存在的标记（撤销 = 删除该文件）。
pub const CREATED_MARKER: &str = "created.mark";
/// 自上次"保留 / 撤销"以来每次写入的增删行累加（JSON `{added, removed}`），与基线一起清除。
pub const CHURN_FILE: &str = "churn.json";
/// 记录基线 / 新建标记时写下的排序键（十进制纳秒数，本进程内严格递增），决定改动列表先后。
pub const ORDER_FILE: &str = "order.key";
/// 判定二进制时只看开头这么多字节里有没有 NUL。
pub const BINARY_SNIFF_BYTES: usize = 8 * 1024;
/// 超过此大小的文件不提供 diff 文本，避免把大文件整份送进前端。
pub const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;

/// 改动统计进程内缓存的条目上限：远大于单个大对话的条目数（几千），只防长时间运行无界增长。
pub const CHANGE_CACHE_MAX_ENTRIES: usize = 50_000;
/// 修改时间离现在不到这么久的文件不进缓存：同一时间刻度内的同长度改写，长度 + 修改时间分不出来
/// （FAT 系刻度 2 秒，Linux 内核时间戳按时钟节拍走，几毫秒）。
pub const CHANGE_CACHE_RACY_WINDOW: Duration = Duration::from_secs(2);

/// 对话目录下登记应用批次（标签 / 时间）的子目录。
pub const BATCHES_DIR: &str = "batches";
/// 文件副本目录里批次快照的文件名前缀（`batch-<id>.snap` / `batch-<id>.new`）。
pub const BATCH_FILE_PREFIX: &str = "batch-";
/// 批次写入之前的文件内容。
pub const BATCH_SNAPSHOT_EXT: &str = ".snap";
/// 批次写入之前文件不存在的标记（按批次撤销 = 删除该文件）。
pub const BATCH_CREATED_EXT: &str = ".new";
/// 批次登记文件的扩展名。
pub const BATCH_MANIFEST_EXT: &str = "json";

/// 记录被改文件**原始绝对路径**的旁注文件名（便于审计 / 排障，不参与还原寻址）。
pub const ORIGIN_FILE: &str = "origin.txt";

/// FNV-1a 64 位哈希初值。用于把源文件绝对路径映射为文件系统安全的副本目录名。
///
/// 选 FNV-1a 而非 `DefaultHasher`：后者跨 Rust 版本不保证稳定；副本需在"写前
/// 快照"与"还原"两次调用间用同一路径得到同一目录名，必须确定性。
pub const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;

/// FNV-1a 64 位哈希乘数。
pub const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
