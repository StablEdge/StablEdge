//! Linux 图形性能判定：启动时看这台机器能不能给 WebView 提供硬件加速的桌面渲染，
//! 不能就让前端把低图形模式锁定为开启。
//!
//! - 先看显卡（`/sys/class/drm` + `/dev/dri/renderD*` + 渲染相关环境变量）；
//! - 显卡不可用时再看是不是服务器 CPU / 虚拟机 / 服务器机箱，只用来区分原因。
//!
//! 只读 sysfs / procfs / 环境变量，不起子进程、不联网。Windows / macOS 不探测，
//! 直接返回「不适用、不是低性能」，行为与以前一致。判定本身是纯函数，各平台都能单测。

// 判定与解析在非 Linux 上只有单测会用到，正式编译里属于预期内的未用代码。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod constants;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod cpuinfo;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod facts;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod judge;
mod types;

#[cfg(target_os = "linux")]
mod collect;
#[cfg(test)]
mod tests;

use std::sync::OnceLock;

pub use types::GraphicsCapability;

/// 硬件与会话在进程生命周期内不会变，判一次即可；前端多个窗口重复调用也只采集一次。
static CAPABILITY: OnceLock<GraphicsCapability> = OnceLock::new();

/// 本机结论；首次调用时采集并记一行 info 日志。
pub fn current() -> GraphicsCapability {
    CAPABILITY
        .get_or_init(|| {
            let capability = detect();
            trace(&capability);
            capability
        })
        .clone()
}

#[cfg(target_os = "linux")]
fn detect() -> GraphicsCapability {
    let roots = collect::ProbeRoots::default();
    let read_env = |name: &str| std::env::var(name).ok();
    judge::judge(&collect::collect(&roots, &read_env))
}

#[cfg(not(target_os = "linux"))]
fn detect() -> GraphicsCapability {
    GraphicsCapability {
        verdict: types::GraphicsVerdict::NotApplicable,
        low_performance: false,
        reasons: Vec::new(),
        gpu_driver: None,
        drm_drivers: Vec::new(),
        render_nodes: 0,
        cpu_model: None,
        chassis_type: None,
    }
}

fn trace(capability: &GraphicsCapability) {
    tracing::info!(
        target: "graphics_capability",
        verdict = ?capability.verdict,
        low_performance = capability.low_performance,
        reasons = ?capability.reasons,
        gpu_driver = ?capability.gpu_driver,
        drm_drivers = ?capability.drm_drivers,
        render_nodes = capability.render_nodes,
        cpu_model = ?capability.cpu_model,
        chassis_type = ?capability.chassis_type,
        "graphics capability decided"
    );
}
