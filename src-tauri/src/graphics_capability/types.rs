//! 判定结论：命令 `graphics_capability_probe` 的返回体。

use serde::Serialize;

// 每个平台只构造其中一部分变体（Linux 不产出 `NotApplicable`，其他平台只产出它），
// 但前端类型要一份完整的枚举，未构造的变体在各自平台上属于预期内。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GraphicsVerdict {
    /// 非 Linux：不探测。
    NotApplicable,
    /// 有桌面渲染用得上的显卡。
    GpuUsable,
    /// 没有可用显卡，且像服务器 / 虚拟机环境。
    ServerCpu,
    /// 没有可用显卡，CPU 是桌面型号。
    NoUsableGpu,
    /// 结论由 `STABLEDGE_GRAPHICS_CAPABILITY` 强制给出。
    Overridden,
}

/// 只含硬件与会话的技术读数（驱动名、CPU 型号、原因码），不含用户隐私。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GraphicsCapability {
    pub verdict: GraphicsVerdict,
    /// 为真时前端把低图形模式锁定为开启。
    pub low_performance: bool,
    /// 判定依据的原因码，见 `constants::reason`。
    pub reasons: Vec<String>,
    /// 判为可用的那块卡的驱动名。
    pub gpu_driver: Option<String>,
    /// 全部卡读到的驱动名（读不到的不列）。
    pub drm_drivers: Vec<String>,
    pub render_nodes: u32,
    pub cpu_model: Option<String>,
    pub chassis_type: Option<u32>,
}
