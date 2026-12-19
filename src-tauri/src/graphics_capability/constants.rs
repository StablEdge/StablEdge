//! 图形性能判定的名单、原因码与环境变量名；改口径只改这里。
//! sysfs / procfs 的目录布局只有采集用，放在 `collect.rs`。

/// 没有可用显卡、CPU 也不像服务器时算不算低性能。用户目前要求一律按低性能处理，
/// 以后可能改口径。
pub const NO_GPU_DESKTOP_CPU_IS_LOW_PERFORMANCE: bool = true;

/// 软件 / 虚拟 / 带外管理显示的 DRM 驱动名（`device/driver` 软链的末段，不分大小写）：
/// 能点亮屏幕，但没有可供桌面合成用的 3D 加速。
pub const NON_RENDERING_DRM_DRIVERS: &[&str] = &[
    // 固件帧缓冲接管的软件显示
    "simpledrm",
    "simple-framebuffer",
    "efidrm",
    "vesadrm",
    "ofdrm",
    // 虚拟机 / 云主机的虚拟显卡
    "vkms",
    "bochs",
    "bochs-drm",
    "cirrus",
    "cirrus-qemu",
    "qxl",
    "virtio_gpu",
    "virtio-gpu",
    "virtio-pci",
    "vmwgfx",
    "vboxvideo",
    "hyperv_drm",
    "hyperv_fb",
    // 服务器 BMC 带外管理显示
    "ast",
    "mgag200",
    "hibmc-drm",
    // USB 外接显示（只做扫描输出）
    "udl",
    "gud",
    "evdi",
];
/// 按前缀匹配的同类驱动：Xen 前端驱动在不同内核上叫 `xen-drm-front` / `xen_drm_front` 等。
pub const NON_RENDERING_DRM_DRIVER_PREFIXES: &[&str] = &["xen"];

/// `device/boot_vga` 为该值表示固件开机时用它输出画面。
pub const BOOT_VGA_ACTIVE: &str = "1";
/// 连接器 `status` 为该值表示接着显示器。
pub const CONNECTOR_CONNECTED: &str = "connected";

pub const ENV_LIBGL_ALWAYS_SOFTWARE: &str = "LIBGL_ALWAYS_SOFTWARE";
pub const ENV_GALLIUM_DRIVER: &str = "GALLIUM_DRIVER";
pub const ENV_MESA_LOADER_DRIVER_OVERRIDE: &str = "MESA_LOADER_DRIVER_OVERRIDE";
pub const ENV_WEBKIT_DISABLE_COMPOSITING_MODE: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
/// 存在其一即视为远程桌面会话（xrdp / VNC），画面经软件编码送出，显卡帮不上忙。
pub const REMOTE_SESSION_ENVS: &[&str] = &["XRDP_SESSION", "VNCDESKTOP"];
/// 布尔型环境变量视为开启的取值（不分大小写）。
pub const ENV_TRUE_VALUES: &[&str] = &["1", "true"];
/// `GALLIUM_DRIVER` / `MESA_LOADER_DRIVER_OVERRIDE` 指向这些驱动即为软件渲染。
pub const SOFTWARE_RENDER_DRIVERS: &[&str] = &["llvmpipe", "softpipe", "swrast"];

/// 服务器 CPU 型号关键词：每一项里的子串都出现（不分大小写）才算命中。
/// 飞腾只列服务器系列：FT-2000/4、D2000、E2000 是桌面 / 嵌入式型号，故意不收。
pub const SERVER_CPU_MODEL_PATTERNS: &[&[&str]] = &[
    &["xeon"],
    &["epyc"],
    &["opteron"],
    &["atom(tm) cpu c"],
    &["hygon"],
    &["kunpeng"],
    &["ampere"],
    &["altra"],
    &["neoverse"],
    &["graviton"],
    &["thunderx"],
    &["cavium"],
    &["centriq"],
    &["yitian"],
    &["ft-2000+"],
    &["ft-1500a/16"],
    &["s2500"],
    &["s5000"],
    &["loongson-3c"],
    &["loongson-3d"],
    &["power7"],
    &["power8"],
    &["power9"],
    &["power10"],
    &["power11"],
    &["zhaoxin", "kh-"],
    &["kaisheng"],
];
/// ARM 服务器核 `(CPU implementer, CPU part)`；part 为 `None` 表示该厂商只做服务器核。
pub const SERVER_ARM_CORES: &[(u32, Option<u32>)] = &[
    (0x41, Some(0xd0c)), // Neoverse N1
    (0x41, Some(0xd40)), // Neoverse V1
    (0x41, Some(0xd49)), // Neoverse N2
    (0x41, Some(0xd4f)), // Neoverse V2
    (0x41, Some(0xd8e)), // Neoverse N3
    (0x41, Some(0xd84)), // Neoverse V3
    (0x42, Some(0x516)), // Broadcom Vulcan（ThunderX2 前身）
    (0x43, None),        // Cavium ThunderX 系列
    (0x48, Some(0xd01)), // 华为鲲鹏 TSV110
    (0x51, Some(0xc00)), // 高通 Centriq Falkor
    (0x70, Some(0x662)), // 飞腾 FTC662（FT-2000+/64）
    (0xc0, None),        // Ampere
];
/// `/proc/cpuinfo` 的 `flags` 带它表示跑在虚拟机 / 云主机里。
pub const HYPERVISOR_FLAG: &str = "hypervisor";
/// SMBIOS 服务器类机箱：Main Server、Rack Mount、Multi-system、Blade、Blade Enclosure。
pub const SERVER_CHASSIS_TYPES: &[u32] = &[17, 23, 25, 28, 29];

/// `/proc/cpuinfo` 里按优先级取 CPU 型号的字段名（不分大小写；LoongArch 写作 `Model Name`）。
pub const CPUINFO_MODEL_KEYS: &[&str] = &["model name", "hardware", "cpu model", "cpu"];
pub const CPUINFO_IMPLEMENTER_KEY: &str = "cpu implementer";
pub const CPUINFO_PART_KEY: &str = "cpu part";
pub const CPUINFO_FLAGS_KEY: &str = "flags";
pub const CPUINFO_SEPARATOR: char = ':';
pub const HEX_PREFIX: &str = "0x";
pub const HEX_RADIX: u32 = 16;

/// 锁定后界面上没有出口，排查和测试靠它强制结论（只在 Linux 上读）。
pub const OVERRIDE_ENV: &str = "STABLEDGE_GRAPHICS_CAPABILITY";
pub const OVERRIDE_LOW: &str = "low";
pub const OVERRIDE_USABLE: &str = "usable";

/// 原因码：稳定字符串，进日志与返回体。
pub mod reason {
    pub const OVERRIDE_LOW: &str = "override_low";
    pub const OVERRIDE_USABLE: &str = "override_usable";
    pub const OVERRIDE_INVALID: &str = "override_invalid";
    pub const GPU_BOOT_VGA: &str = "gpu_boot_vga";
    pub const GPU_DISPLAY_CONNECTED: &str = "gpu_display_connected";
    pub const NO_DRM_CARD: &str = "no_drm_card";
    pub const NO_HARDWARE_GPU: &str = "no_hardware_gpu";
    pub const NO_DISPLAY_GPU: &str = "no_display_gpu";
    pub const NO_RENDER_NODE: &str = "no_render_node";
    pub const SOFTWARE_RENDERING: &str = "software_rendering";
    pub const REMOTE_SESSION: &str = "remote_session";
    pub const SERVER_CPU_MODEL: &str = "server_cpu_model";
    pub const SERVER_CPU_CORE: &str = "server_cpu_core";
    pub const HYPERVISOR: &str = "hypervisor";
    pub const SERVER_CHASSIS: &str = "server_chassis";
}
