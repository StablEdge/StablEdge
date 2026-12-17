//! `collect.rs` 的单元测试：用临时目录模拟 sysfs / procfs / devfs（只在 Linux 上编译）。

use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use super::*;

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
    fs::write(path, text).expect("write");
}

fn roots(base: &Path) -> ProbeRoots {
    ProbeRoots {
        sys: base.join("sys"),
        proc: base.join("proc"),
        dev: base.join("dev"),
    }
}

fn add_card(drm: &Path, card: &str, driver: &str, boot_vga: &str) {
    let device = drm.join(card).join("device");
    fs::create_dir_all(&device).expect("mkdir device");
    symlink(
        Path::new("../../bus/pci/drivers").join(driver),
        device.join("driver"),
    )
    .expect("symlink driver");
    write(&device.join("boot_vga"), boot_vga);
}

fn add_connector(drm: &Path, name: &str, status: &str) {
    write(&drm.join(name).join("status"), status);
}

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn reads_cards_connectors_render_nodes_cpu_and_chassis() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let roots = roots(tmp.path());
    let drm = roots.sys.join("class/drm");
    add_card(&drm, "card1", "amdgpu", "1\n");
    add_card(&drm, "card0", "simpledrm", "0\n");
    add_connector(&drm, "card1-eDP-1", "connected\n");
    add_connector(&drm, "card1-HDMI-A-1", "disconnected\n");
    add_connector(&drm, "card10-DP-1", "connected\n");
    write(&drm.join("version"), "drm 1.1.0\n");
    write(&roots.dev.join("dri/renderD128"), "");
    write(&roots.dev.join("dri/card1"), "");
    write(&roots.sys.join("class/dmi/id/chassis_type"), "10\n");
    write(
        &roots.proc.join("cpuinfo"),
        "model name\t: AMD Ryzen 7 5800H with Radeon Graphics\nflags\t\t: fpu sse2\n",
    );

    let facts = collect(&roots, &no_env);

    assert_eq!(facts.cards.len(), 2);
    assert_eq!(facts.cards[0].driver.as_deref(), Some("simpledrm"));
    assert!(!facts.cards[0].boot_vga);
    assert_eq!(facts.cards[0].connected_connectors, 0);
    assert_eq!(facts.cards[1].driver.as_deref(), Some("amdgpu"));
    assert!(facts.cards[1].boot_vga);
    // `card10-DP-1` 不属于 `card1`。
    assert_eq!(facts.cards[1].connected_connectors, 1);
    assert_eq!(facts.render_nodes, 1);
    assert_eq!(facts.chassis_type, Some(10));
    assert_eq!(
        facts.cpu.model.as_deref(),
        Some("AMD Ryzen 7 5800H with Radeon Graphics")
    );
    assert!(!facts.cpu.hypervisor);
}

#[test]
fn missing_roots_yield_empty_facts() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let facts = collect(&roots(tmp.path()), &no_env);
    assert!(facts.cards.is_empty());
    assert_eq!(facts.render_nodes, 0);
    assert_eq!(facts.chassis_type, None);
    assert_eq!(facts.cpu, Default::default());
    assert_eq!(facts.env, Default::default());
}

#[test]
fn card_without_driver_link_has_no_driver() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let roots = roots(tmp.path());
    fs::create_dir_all(roots.sys.join("class/drm/card0")).expect("mkdir");
    let facts = collect(&roots, &no_env);
    assert_eq!(facts.cards.len(), 1);
    assert_eq!(facts.cards[0].driver, None);
    assert!(!facts.cards[0].boot_vga);
}

#[test]
fn reads_session_env_through_the_lookup() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let table: HashMap<&str, &str> = [
        ("LIBGL_ALWAYS_SOFTWARE", "1"),
        ("GALLIUM_DRIVER", "llvmpipe"),
        ("XRDP_SESSION", ""),
        ("STABLEDGE_GRAPHICS_CAPABILITY", "low"),
    ]
    .into_iter()
    .collect();
    let lookup = |name: &str| table.get(name).map(|v| (*v).to_owned());
    let env = collect(&roots(tmp.path()), &lookup).env;
    assert_eq!(env.libgl_always_software.as_deref(), Some("1"));
    assert_eq!(env.gallium_driver.as_deref(), Some("llvmpipe"));
    assert_eq!(env.mesa_loader_driver_override, None);
    assert_eq!(env.webkit_disable_compositing_mode, None);
    assert!(env.remote_session);
    assert_eq!(env.capability_override.as_deref(), Some("low"));
}
