//! 判定的单元测试（纯函数，各平台都跑）；cpuinfo 解析的在 `cpuinfo_tests.rs`。

use super::constants::reason;
use super::facts::{CpuFacts, DrmCard, GraphicsFacts, SessionEnv};
use super::judge::judge;
use super::types::GraphicsVerdict;

fn card(driver: &str, boot_vga: bool, connected: u32) -> DrmCard {
    DrmCard {
        driver: Some(driver.to_owned()),
        boot_vga,
        connected_connectors: connected,
    }
}

fn cpu(model: &str) -> CpuFacts {
    CpuFacts {
        model: Some(model.to_owned()),
        ..CpuFacts::default()
    }
}

/// 实测机：AMD 核显、开机显卡、内屏接着、有渲染节点、笔记本机箱。
fn laptop() -> GraphicsFacts {
    GraphicsFacts {
        cards: vec![card("amdgpu", true, 1)],
        render_nodes: 1,
        cpu: cpu("AMD Ryzen 7 5800H with Radeon Graphics"),
        chassis_type: Some(10),
        env: SessionEnv::default(),
    }
}

/// 没有任何可用显卡的桌面机，CPU 型号由调用方填。
pub(super) fn headless(model: &str) -> GraphicsFacts {
    GraphicsFacts {
        cpu: cpu(model),
        ..GraphicsFacts::default()
    }
}

fn with_override(value: &str) -> GraphicsFacts {
    let mut facts = laptop();
    facts.env.capability_override = Some(value.to_owned());
    facts
}

fn arm_core(implementer: u32, part: u32) -> GraphicsFacts {
    GraphicsFacts {
        cpu: CpuFacts {
            implementer: Some(implementer),
            part: Some(part),
            ..CpuFacts::default()
        },
        ..GraphicsFacts::default()
    }
}

fn has(reasons: &[String], code: &str) -> bool {
    reasons.iter().any(|r| r == code)
}

#[test]
fn measured_laptop_gpu_is_usable() {
    let result = judge(&laptop());
    assert_eq!(result.verdict, GraphicsVerdict::GpuUsable);
    assert!(!result.low_performance);
    assert_eq!(result.gpu_driver.as_deref(), Some("amdgpu"));
    assert_eq!(result.reasons, vec![reason::GPU_BOOT_VGA.to_owned()]);
    assert_eq!(result.drm_drivers, vec!["amdgpu".to_owned()]);
    assert_eq!(result.chassis_type, Some(10));
}

#[test]
fn forced_software_rendering_makes_gpu_unusable() {
    for (apply, value) in [(0, "1"), (1, "llvmpipe"), (2, "SWRAST"), (3, "true")] {
        let mut facts = laptop();
        let slot = match apply {
            0 => &mut facts.env.libgl_always_software,
            1 => &mut facts.env.gallium_driver,
            2 => &mut facts.env.mesa_loader_driver_override,
            _ => &mut facts.env.webkit_disable_compositing_mode,
        };
        *slot = Some(value.to_owned());
        let result = judge(&facts);
        assert_eq!(result.verdict, GraphicsVerdict::NoUsableGpu, "{value}");
        assert!(result.low_performance);
        assert!(has(&result.reasons, reason::SOFTWARE_RENDERING));
        assert_eq!(result.gpu_driver, None);
    }
}

#[test]
fn falsy_software_env_keeps_gpu_usable() {
    let mut facts = laptop();
    facts.env.libgl_always_software = Some("0".to_owned());
    facts.env.gallium_driver = Some("radeonsi".to_owned());
    assert_eq!(judge(&facts).verdict, GraphicsVerdict::GpuUsable);
}

#[test]
fn virtual_gpu_in_vm_is_server() {
    let mut facts = headless("AMD Ryzen 7 5800H with Radeon Graphics");
    facts.cards = vec![card("virtio_gpu", true, 1)];
    facts.render_nodes = 1;
    facts.cpu.hypervisor = true;
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::ServerCpu);
    assert!(result.low_performance);
    assert!(has(&result.reasons, reason::NO_HARDWARE_GPU));
    assert!(has(&result.reasons, reason::HYPERVISOR));
}

#[test]
fn xeon_with_bmc_display_is_server() {
    let mut facts = headless("Intel(R) Xeon(R) Gold 6248 CPU @ 2.50GHz");
    facts.cards = vec![card("ast", true, 1)];
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::ServerCpu);
    assert!(has(&result.reasons, reason::NO_HARDWARE_GPU));
    assert!(has(&result.reasons, reason::SERVER_CPU_MODEL));
}

#[test]
fn xen_prefixed_driver_is_not_hardware() {
    let mut facts = headless("AMD Ryzen 5 5600G");
    facts.cards = vec![card("xen-drm-front", true, 1)];
    facts.render_nodes = 1;
    assert!(has(&judge(&facts).reasons, reason::NO_HARDWARE_GPU));
}

#[test]
fn compute_card_without_display_is_not_usable() {
    let mut facts = laptop();
    facts.cards = vec![card("ast", true, 1), card("nvidia", false, 0)];
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::NoUsableGpu);
    assert!(has(&result.reasons, reason::NO_DISPLAY_GPU));
}

#[test]
fn secondary_gpu_with_connected_display_is_usable() {
    let mut facts = laptop();
    facts.cards = vec![card("simpledrm", true, 0), card("i915", false, 2)];
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::GpuUsable);
    assert_eq!(result.gpu_driver.as_deref(), Some("i915"));
    assert_eq!(
        result.reasons,
        vec![reason::GPU_DISPLAY_CONNECTED.to_owned()]
    );
}

#[test]
fn no_card_on_desktop_cpu_is_low_but_not_server() {
    let result = judge(&headless("Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz"));
    assert_eq!(result.verdict, GraphicsVerdict::NoUsableGpu);
    assert!(result.low_performance);
    assert!(has(&result.reasons, reason::NO_DRM_CARD));
    assert!(has(&result.reasons, reason::NO_RENDER_NODE));
}

#[test]
fn missing_render_node_makes_gpu_unusable() {
    let mut facts = laptop();
    facts.render_nodes = 0;
    let result = judge(&facts);
    assert_eq!(result.reasons, vec![reason::NO_RENDER_NODE.to_owned()]);
}

#[test]
fn remote_session_makes_gpu_unusable() {
    let mut facts = laptop();
    facts.env.remote_session = true;
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::NoUsableGpu);
    assert!(has(&result.reasons, reason::REMOTE_SESSION));
}

#[test]
fn override_wins_in_both_directions() {
    let low = judge(&with_override(" LOW "));
    assert_eq!(low.verdict, GraphicsVerdict::Overridden);
    assert!(low.low_performance);
    assert_eq!(low.reasons, vec![reason::OVERRIDE_LOW.to_owned()]);

    let mut facts = headless("Intel(R) Xeon(R) E5-2680 v4");
    facts.env.capability_override = Some("Usable".to_owned());
    let usable = judge(&facts);
    assert_eq!(usable.verdict, GraphicsVerdict::Overridden);
    assert!(!usable.low_performance);
    assert_eq!(usable.reasons, vec![reason::OVERRIDE_USABLE.to_owned()]);
}

#[test]
fn invalid_or_empty_override_falls_through() {
    let invalid = judge(&with_override("fast"));
    assert_eq!(invalid.verdict, GraphicsVerdict::GpuUsable);
    assert!(has(&invalid.reasons, reason::OVERRIDE_INVALID));

    let empty = judge(&with_override("  "));
    assert_eq!(empty.verdict, GraphicsVerdict::GpuUsable);
    assert!(!has(&empty.reasons, reason::OVERRIDE_INVALID));
}

#[test]
fn phytium_desktop_models_are_not_server() {
    for model in ["Phytium,FT-2000/4", "Phytium,D2000/8", "FT-2000/4"] {
        let result = judge(&headless(model));
        assert_eq!(result.verdict, GraphicsVerdict::NoUsableGpu, "{model}");
    }
}

#[test]
fn phytium_server_models_are_server() {
    for model in ["Phytium,FT-2000+/64", "Phytium S2500"] {
        let result = judge(&headless(model));
        assert_eq!(result.verdict, GraphicsVerdict::ServerCpu, "{model}");
        assert!(has(&result.reasons, reason::SERVER_CPU_MODEL), "{model}");
    }
}

#[test]
fn arm_server_cores_match_by_implementer_and_part() {
    for (implementer, part) in [(0x41, 0xd0c), (0x48, 0xd01), (0xc0, 0xac3)] {
        let result = judge(&arm_core(implementer, part));
        assert_eq!(
            result.verdict,
            GraphicsVerdict::ServerCpu,
            "{implementer:#x}"
        );
        assert!(has(&result.reasons, reason::SERVER_CPU_CORE));
    }
    // Cortex-A72（树莓派 4）不是服务器核。
    assert_eq!(
        judge(&arm_core(0x41, 0xd08)).verdict,
        GraphicsVerdict::NoUsableGpu
    );
}

#[test]
fn rack_chassis_counts_as_server() {
    let mut facts = headless("AMD Ryzen 9 7950X");
    facts.chassis_type = Some(23);
    let result = judge(&facts);
    assert_eq!(result.verdict, GraphicsVerdict::ServerCpu);
    assert!(has(&result.reasons, reason::SERVER_CHASSIS));
}

#[test]
fn server_signals_do_not_matter_when_gpu_is_usable() {
    let mut facts = laptop();
    facts.cpu = cpu("AMD EPYC 7763 64-Core Processor");
    facts.cpu.hypervisor = true;
    facts.chassis_type = Some(17);
    assert_eq!(judge(&facts).verdict, GraphicsVerdict::GpuUsable);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn non_linux_is_not_applicable_and_not_low() {
    let result = super::current();
    assert_eq!(result.verdict, GraphicsVerdict::NotApplicable);
    assert!(!result.low_performance);
    assert!(result.reasons.is_empty());
}
