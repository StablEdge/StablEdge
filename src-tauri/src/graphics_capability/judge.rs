//! 判定（纯函数，不带平台 cfg）：输入采集到的事实，输出结论，任何平台都能单测。
//!
//! 顺序：环境变量覆盖 → 显卡可用就结束 → 否则看是不是服务器 / 虚拟机环境。

use super::constants::{
    reason, BOOT_VGA_ACTIVE, ENV_TRUE_VALUES, NON_RENDERING_DRM_DRIVERS,
    NON_RENDERING_DRM_DRIVER_PREFIXES, NO_GPU_DESKTOP_CPU_IS_LOW_PERFORMANCE, OVERRIDE_LOW,
    OVERRIDE_USABLE, SERVER_ARM_CORES, SERVER_CHASSIS_TYPES, SERVER_CPU_MODEL_PATTERNS,
    SOFTWARE_RENDER_DRIVERS,
};
use super::facts::{CpuFacts, DrmCard, GraphicsFacts, SessionEnv};
use super::types::{GraphicsCapability, GraphicsVerdict};

enum Forced {
    Low,
    Usable,
    Invalid,
}

pub fn judge(facts: &GraphicsFacts) -> GraphicsCapability {
    let mut reasons = Vec::new();
    match forced(facts.env.capability_override.as_deref()) {
        Some(Forced::Low) => return overridden(facts, true, reason::OVERRIDE_LOW),
        Some(Forced::Usable) => return overridden(facts, false, reason::OVERRIDE_USABLE),
        Some(Forced::Invalid) => reasons.push(reason::OVERRIDE_INVALID),
        None => {}
    }
    match assess_gpu(facts) {
        Ok((driver, why)) => {
            reasons.push(why);
            conclude(
                facts,
                GraphicsVerdict::GpuUsable,
                false,
                Some(driver),
                reasons,
            )
        }
        Err(missing) => {
            reasons.extend(missing);
            let server = server_reasons(&facts.cpu, facts.chassis_type);
            if server.is_empty() {
                let low = NO_GPU_DESKTOP_CPU_IS_LOW_PERFORMANCE;
                conclude(facts, GraphicsVerdict::NoUsableGpu, low, None, reasons)
            } else {
                reasons.extend(server);
                conclude(facts, GraphicsVerdict::ServerCpu, true, None, reasons)
            }
        }
    }
}

/// 采集方用它比较 `device/boot_vga` 原值，口径与判定放在一处。
pub fn is_boot_vga(raw: &str) -> bool {
    raw.trim() == BOOT_VGA_ACTIVE
}

fn forced(value: Option<&str>) -> Option<Forced> {
    let value = value?.trim();
    if value.is_empty() {
        None
    } else if value.eq_ignore_ascii_case(OVERRIDE_LOW) {
        Some(Forced::Low)
    } else if value.eq_ignore_ascii_case(OVERRIDE_USABLE) {
        Some(Forced::Usable)
    } else {
        Some(Forced::Invalid)
    }
}

/// 可用时返回（驱动名, 原因码）；不可用时返回全部不满足项，方便一次看清。
fn assess_gpu(facts: &GraphicsFacts) -> Result<(String, &'static str), Vec<&'static str>> {
    let mut missing = Vec::new();
    let display = match find_display_gpu(&facts.cards) {
        Ok(hit) => Some(hit),
        Err(why) => {
            missing.push(why);
            None
        }
    };
    if facts.render_nodes == 0 {
        missing.push(reason::NO_RENDER_NODE);
    }
    if software_rendering_forced(&facts.env) {
        missing.push(reason::SOFTWARE_RENDERING);
    }
    if facts.env.remote_session {
        missing.push(reason::REMOTE_SESSION);
    }
    match display {
        Some((driver, why)) if missing.is_empty() => Ok((driver.to_owned(), why)),
        _ => Err(missing),
    }
}

/// 第一块「硬件驱动 + 桌面用得上」的卡。
fn find_display_gpu(cards: &[DrmCard]) -> Result<(&str, &'static str), &'static str> {
    if cards.is_empty() {
        return Err(reason::NO_DRM_CARD);
    }
    let mut hardware = cards.iter().filter_map(|card| {
        let driver = card.driver.as_deref()?;
        (!is_non_rendering_driver(driver)).then_some((driver, card))
    });
    let mut any_hardware = false;
    let found = hardware.find_map(|(driver, card)| {
        any_hardware = true;
        display_reason(card).map(|why| (driver, why))
    });
    match found {
        Some(hit) => Ok(hit),
        None if any_hardware => Err(reason::NO_DISPLAY_GPU),
        None => Err(reason::NO_HARDWARE_GPU),
    }
}

fn display_reason(card: &DrmCard) -> Option<&'static str> {
    if card.boot_vga {
        Some(reason::GPU_BOOT_VGA)
    } else if card.connected_connectors > 0 {
        Some(reason::GPU_DISPLAY_CONNECTED)
    } else {
        None
    }
}

fn is_non_rendering_driver(driver: &str) -> bool {
    let lower = driver.to_ascii_lowercase();
    NON_RENDERING_DRM_DRIVERS.contains(&lower.as_str())
        || NON_RENDERING_DRM_DRIVER_PREFIXES
            .iter()
            .any(|prefix| lower.starts_with(prefix))
}

fn software_rendering_forced(env: &SessionEnv) -> bool {
    is_env_true(env.libgl_always_software.as_deref())
        || is_software_driver(env.gallium_driver.as_deref())
        || is_software_driver(env.mesa_loader_driver_override.as_deref())
        || is_env_true(env.webkit_disable_compositing_mode.as_deref())
}

fn is_env_true(value: Option<&str>) -> bool {
    value.is_some_and(|v| {
        ENV_TRUE_VALUES
            .iter()
            .any(|t| v.trim().eq_ignore_ascii_case(t))
    })
}

fn is_software_driver(value: Option<&str>) -> bool {
    value.is_some_and(|v| {
        SOFTWARE_RENDER_DRIVERS
            .iter()
            .any(|d| v.trim().eq_ignore_ascii_case(d))
    })
}

fn server_reasons(cpu: &CpuFacts, chassis_type: Option<u32>) -> Vec<&'static str> {
    let mut found = Vec::new();
    if cpu.model.as_deref().is_some_and(is_server_model) {
        found.push(reason::SERVER_CPU_MODEL);
    }
    if is_server_core(cpu.implementer, cpu.part) {
        found.push(reason::SERVER_CPU_CORE);
    }
    if cpu.hypervisor {
        found.push(reason::HYPERVISOR);
    }
    if chassis_type.is_some_and(|kind| SERVER_CHASSIS_TYPES.contains(&kind)) {
        found.push(reason::SERVER_CHASSIS);
    }
    found
}

fn is_server_model(model: &str) -> bool {
    let lower = model.to_ascii_lowercase();
    SERVER_CPU_MODEL_PATTERNS
        .iter()
        .any(|pattern| pattern.iter().all(|needle| lower.contains(needle)))
}

fn is_server_core(implementer: Option<u32>, part: Option<u32>) -> bool {
    let Some(implementer) = implementer else {
        return false;
    };
    SERVER_ARM_CORES.iter().any(|(vendor, core)| {
        *vendor == implementer
            && match core {
                None => true,
                Some(core) => part == Some(*core),
            }
    })
}

fn overridden(facts: &GraphicsFacts, low: bool, why: &'static str) -> GraphicsCapability {
    conclude(facts, GraphicsVerdict::Overridden, low, None, vec![why])
}

fn conclude(
    facts: &GraphicsFacts,
    verdict: GraphicsVerdict,
    low_performance: bool,
    gpu_driver: Option<String>,
    reasons: Vec<&'static str>,
) -> GraphicsCapability {
    GraphicsCapability {
        verdict,
        low_performance,
        reasons: reasons.into_iter().map(str::to_owned).collect(),
        gpu_driver,
        drm_drivers: drivers_of(&facts.cards),
        render_nodes: facts.render_nodes,
        cpu_model: facts.cpu.model.clone(),
        chassis_type: facts.chassis_type,
    }
}

fn drivers_of(cards: &[DrmCard]) -> Vec<String> {
    cards.iter().filter_map(|c| c.driver.clone()).collect()
}
