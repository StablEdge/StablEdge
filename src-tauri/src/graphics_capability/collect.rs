//! Linux 事实采集：只读 sysfs / procfs / devfs 与环境变量，不起子进程、不联网。
//! 根目录作参数传入，单测用临时目录模拟；任何一项读不到都按「没有」处理，不报错。

use std::fs;
use std::path::{Path, PathBuf};

use super::constants::{
    CONNECTOR_CONNECTED, ENV_GALLIUM_DRIVER, ENV_LIBGL_ALWAYS_SOFTWARE,
    ENV_MESA_LOADER_DRIVER_OVERRIDE, ENV_WEBKIT_DISABLE_COMPOSITING_MODE, OVERRIDE_ENV,
    REMOTE_SESSION_ENVS,
};
use super::cpuinfo;
use super::facts::{DrmCard, GraphicsFacts, SessionEnv};
use super::judge::is_boot_vga;

const DEFAULT_SYS_ROOT: &str = "/sys";
const DEFAULT_PROC_ROOT: &str = "/proc";
const DEFAULT_DEV_ROOT: &str = "/dev";
/// 相对 sys 根。
const DRM_CLASS_DIR: &str = "class/drm";
/// 相对 sys 根。
const CHASSIS_TYPE_FILE: &str = "class/dmi/id/chassis_type";
/// 相对 dev 根。
const DRI_DIR: &str = "dri";
/// 相对 proc 根。
const CPUINFO_FILE: &str = "cpuinfo";
const CARD_PREFIX: &str = "card";
const RENDER_NODE_PREFIX: &str = "renderD";
/// 连接器目录名形如 `card0-eDP-1`。
const CONNECTOR_SEPARATOR: char = '-';
/// 相对 `cardN`。
const CARD_DRIVER_LINK: &str = "device/driver";
const CARD_BOOT_VGA_FILE: &str = "device/boot_vga";
/// 相对连接器目录。
const CONNECTOR_STATUS_FILE: &str = "status";

/// 采集用的三个根目录。
pub struct ProbeRoots {
    pub sys: PathBuf,
    pub proc: PathBuf,
    pub dev: PathBuf,
}

impl Default for ProbeRoots {
    fn default() -> Self {
        Self {
            sys: PathBuf::from(DEFAULT_SYS_ROOT),
            proc: PathBuf::from(DEFAULT_PROC_ROOT),
            dev: PathBuf::from(DEFAULT_DEV_ROOT),
        }
    }
}

/// `env` 按变量名取值；正式调用传 `std::env::var`，单测传固定表。
pub fn collect(roots: &ProbeRoots, env: &dyn Fn(&str) -> Option<String>) -> GraphicsFacts {
    let cpuinfo_text = read_text(&roots.proc.join(CPUINFO_FILE)).unwrap_or_default();
    GraphicsFacts {
        cards: drm_cards(&roots.sys.join(DRM_CLASS_DIR)),
        render_nodes: render_nodes(&roots.dev.join(DRI_DIR)),
        cpu: cpuinfo::parse(&cpuinfo_text),
        chassis_type: read_text(&roots.sys.join(CHASSIS_TYPE_FILE))
            .and_then(|raw| raw.trim().parse().ok()),
        env: session_env(env),
    }
}

fn drm_cards(drm_dir: &Path) -> Vec<DrmCard> {
    let names = entry_names(drm_dir);
    let mut cards: Vec<&String> = names.iter().filter(|name| is_card_name(name)).collect();
    // 目录遍历顺序不稳定，按名字排好让日志与返回体可复现。
    cards.sort();
    cards
        .into_iter()
        .map(|card| DrmCard {
            driver: driver_name(&drm_dir.join(card).join(CARD_DRIVER_LINK)),
            boot_vga: read_text(&drm_dir.join(card).join(CARD_BOOT_VGA_FILE))
                .is_some_and(|raw| is_boot_vga(&raw)),
            connected_connectors: connected_connectors(drm_dir, card, &names),
        })
        .collect()
}

/// 只认 `card` + 数字，排除 `card0-eDP-1` 这类连接器目录。
fn is_card_name(name: &str) -> bool {
    name.strip_prefix(CARD_PREFIX)
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()))
}

fn connected_connectors(drm_dir: &Path, card: &str, names: &[String]) -> u32 {
    let prefix = format!("{card}{CONNECTOR_SEPARATOR}");
    let connected = names
        .iter()
        .filter(|name| name.starts_with(&prefix))
        .filter(|name| {
            read_text(&drm_dir.join(name).join(CONNECTOR_STATUS_FILE))
                .is_some_and(|status| status.trim() == CONNECTOR_CONNECTED)
        })
        .count();
    u32::try_from(connected).unwrap_or(u32::MAX)
}

fn driver_name(link: &Path) -> Option<String> {
    let target = fs::read_link(link).ok()?;
    target.file_name()?.to_str().map(str::to_owned)
}

fn render_nodes(dri_dir: &Path) -> u32 {
    let count = entry_names(dri_dir)
        .iter()
        .filter(|name| name.starts_with(RENDER_NODE_PREFIX))
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

fn session_env(env: &dyn Fn(&str) -> Option<String>) -> SessionEnv {
    SessionEnv {
        libgl_always_software: env(ENV_LIBGL_ALWAYS_SOFTWARE),
        gallium_driver: env(ENV_GALLIUM_DRIVER),
        mesa_loader_driver_override: env(ENV_MESA_LOADER_DRIVER_OVERRIDE),
        webkit_disable_compositing_mode: env(ENV_WEBKIT_DISABLE_COMPOSITING_MODE),
        remote_session: REMOTE_SESSION_ENVS.iter().any(|&name| env(name).is_some()),
        capability_override: env(OVERRIDE_ENV),
    }
}

fn entry_names(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect()
}

fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

#[cfg(test)]
#[path = "collect_tests.rs"]
mod collect_tests;
