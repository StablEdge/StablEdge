//! 采集到的事实：判定的唯一输入。只放原始读数，不放结论，这样判定能脱离 Linux 单测。

/// `/sys/class/drm/cardN` 一块卡（不含 `cardN-eDP-1` 这类连接器目录）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DrmCard {
    /// `device/driver` 软链的末段；读不到为 `None`。
    pub driver: Option<String>,
    /// `device/boot_vga` 为 `1`。
    pub boot_vga: bool,
    /// 名下 `status` 为 `connected` 的连接器个数。
    pub connected_connectors: u32,
}

/// `/proc/cpuinfo` 里与判定有关的字段（取第一个出现的值）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CpuFacts {
    /// 型号串：依次取 `model name` / `Hardware` / `cpu model` / `cpu`。
    pub model: Option<String>,
    /// ARM 的 `CPU implementer`。
    pub implementer: Option<u32>,
    /// ARM 的 `CPU part`。
    pub part: Option<u32>,
    /// `flags` 里有 `hypervisor`。
    pub hypervisor: bool,
}

/// 当前会话里与渲染有关的环境变量原值（未设置为 `None`）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionEnv {
    pub libgl_always_software: Option<String>,
    pub gallium_driver: Option<String>,
    pub mesa_loader_driver_override: Option<String>,
    pub webkit_disable_compositing_mode: Option<String>,
    /// 存在 `XRDP_SESSION` 或 `VNCDESKTOP`。
    pub remote_session: bool,
    /// `STABLEDGE_GRAPHICS_CAPABILITY` 原值。
    pub capability_override: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GraphicsFacts {
    /// `/sys/class/drm` 读不了或为空时是空表。
    pub cards: Vec<DrmCard>,
    /// `/dev/dri/renderD*` 个数。
    pub render_nodes: u32,
    pub cpu: CpuFacts,
    /// `/sys/class/dmi/id/chassis_type`。
    pub chassis_type: Option<u32>,
    pub env: SessionEnv,
}
