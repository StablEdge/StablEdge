//! 窗口属性的读取与解析，以及 `/proc` 里的进程信息。
//!
//! 读属性一律先看回包的 `format` 再取值：xcb 的 `GetPropertyReply::value::<P>()` 在格式对不上时会
//! panic，别的程序把属性写成什么格式我们管不了。

use xcb::{x, Xid};

/// 读一条属性；属性不存在、窗口没了都当作"没有"（窗口没了由调用方另行判断）。
fn get(
    conn: &xcb::Connection,
    window: x::Window,
    property: x::Atom,
    long_length: u32,
) -> Option<x::GetPropertyReply> {
    if property.is_none() {
        return None;
    }
    let cookie = conn.send_request(&x::GetProperty {
        delete: false,
        window,
        property,
        r#type: x::ATOM_ANY,
        long_offset: 0,
        long_length,
    });
    conn.wait_for_reply(cookie).ok()
}

/// 32 位属性（CARDINAL、WINDOW、ATOM 列表）。
pub(super) fn u32s(conn: &xcb::Connection, window: x::Window, property: x::Atom) -> Vec<u32> {
    match get(conn, window, property, 4096) {
        Some(reply) if reply.format() == 32 => reply.value::<u32>().to_vec(),
        _ => Vec::new(),
    }
}

pub(super) fn u32_first(conn: &xcb::Connection, window: x::Window, property: x::Atom) -> Option<u32> {
    match get(conn, window, property, 1) {
        Some(reply) if reply.format() == 32 => reply.value::<u32>().first().copied(),
        _ => None,
    }
}

/// 8 位属性（字符串）。
pub(super) fn bytes(conn: &xcb::Connection, window: x::Window, property: x::Atom) -> Vec<u8> {
    match get(conn, window, property, 16 * 1024) {
        Some(reply) if reply.format() == 8 => reply.value::<u8>().to_vec(),
        _ => Vec::new(),
    }
}

/// 属性里的字符串：UTF-8 优先，不是合法 UTF-8 就按 Latin-1（`WM_NAME` 的 STRING 类型就是 Latin-1）。
/// 去掉结尾的 NUL 与首尾空白。
pub(super) fn text(raw: &[u8]) -> String {
    let end = raw.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
    let raw = &raw[..end];
    let s = match std::str::from_utf8(raw) {
        Ok(s) => s.to_owned(),
        Err(_) => raw.iter().map(|&b| char::from(b)).collect(),
    };
    s.trim().to_owned()
}

/// `WM_CLASS` 是两段以 NUL 结尾的字符串：实例名、类名。取类名，没有就取实例名。
pub(super) fn wm_class_name(raw: &[u8]) -> String {
    let mut parts = raw.split(|&b| b == 0).filter(|p| !p.is_empty());
    let instance = parts.next();
    let class = parts.next();
    class.or(instance).map(text).unwrap_or_default()
}

/// `Xft.dpi` 的值（`RESOURCE_MANAGER` 根窗口属性，每行一条 `名字:\t值`）。
pub(super) fn xft_dpi(resources: &str) -> Option<f32> {
    resources.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if name.trim() != "Xft.dpi" {
            return None;
        }
        value.trim().parse::<f32>().ok().filter(|dpi| *dpi > 0.0)
    })
}

/// 缩放倍数：`Xft.dpi / 96`，没有设置就是 1。
pub(super) fn scale_from_resources(resources: &str) -> f32 {
    xft_dpi(resources).map_or(1.0, |dpi| dpi / 96.0)
}

/// `pid` 是不是 `ancestor` 本身或者它的子孙进程（沿父进程往上最多走 64 层）。
pub(super) fn is_same_or_descendant(pid: u32, ancestor: u32) -> bool {
    is_descendant_with(pid, ancestor, super::procfs::ppid)
}

pub(super) fn is_descendant_with(
    mut pid: u32,
    ancestor: u32,
    parent_of: impl Fn(u32) -> Option<u32>,
) -> bool {
    if ancestor == 0 {
        return false;
    }
    for _ in 0..64 {
        if pid == ancestor {
            return true;
        }
        match parent_of(pid) {
            Some(parent) if parent != 0 && parent != pid => pid = parent,
            _ => return false,
        }
    }
    false
}

/// 进程名：`/proc/<pid>/comm`（内核截到 15 个字符）。
pub(super) fn process_comm(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    let comm = comm.trim();
    (!comm.is_empty()).then(|| comm.to_owned())
}
