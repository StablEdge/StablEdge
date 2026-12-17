//! 限额解包的上限形状与跨入口共用的常量（Q136-A7）。
//!
//! 各入口的具体预设放在各自领域：Skill 见 `security::skill_install::StagingLimits`，
//! 插件见 `plugin::constants`，全局 Worker 见 `global_worker::extract`。

const MIB: u64 = 1024 * 1024;

/// 单个条目「实际写出字节 / 压缩字节」的默认上限。
///
/// 为什么取 200：deflate 对源码、Markdown、JSON 这类文本一般在 3～20 倍，高度重复的
/// 文本也很少超过 100 倍；deflate 的理论极限约 1032 倍，zip bomb 正是贴着这个极限构造的。
/// 200 给正常包留出约 10 倍余量，同时远低于炸弹的典型压缩比。
pub const DEFAULT_MAX_COMPRESSION_RATIO: u64 = 200;

/// 解包后不超过这个字节数的条目不检查压缩比。
///
/// 为什么是 1 MiB：小条目的压缩字节只有几十到几百字节，比值波动很大（例如一个全是空格的
/// 小文件），按比值拒绝容易误伤；而 1 MiB 以内的绝对体积本身无害，总量另有上限兜底。
pub const RATIO_EXEMPT_BYTES: u64 = MIB;

/// 一次解包的上限。所有比较都是「超过才拒」：恰好等于上限放行。
///
/// 字节数一律按**实际写出**的字节计，不信任 zip 头里声明的 size。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtractLimits {
    /// 实际解出的条目数（目录条目也计入；被选择器跳过的条目不计）。
    pub max_entries: usize,
    /// 压缩包本身的字节数。
    pub max_archive_bytes: u64,
    /// 所有普通文件实际写出的总字节数。
    pub max_expanded_bytes: u64,
    /// 单个普通文件实际写出的字节数。
    pub max_single_file_bytes: u64,
    /// 单条目压缩比上限；`None` 表示不检查（只用于需单独评估的下行链路）。
    pub max_compression_ratio: Option<u64>,
}
