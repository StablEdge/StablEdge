//! 显示器：RandR 列出来，整屏取帧就是在根窗口上按这块屏的矩形截。
//!
//! 列法按服务器能力退：RandR ≥ 1.5 用 `GetMonitors`（含用户用 xrandr --setmonitor 拼的逻辑屏）；
//! 低版本用活动 CRTC（模式非 0、宽高非 0），主屏照 `GetOutputPrimary`；没有 RandR 就把整个根窗口
//! 当一块屏。序号就是返回的顺序，服务器不改配置就不变。

use xcb::{randr, x, Xid};

use super::conn::Session;
use super::grab::{self, GrabError};
use super::pixels::Area;
use super::props;

/// 一块显示器在根窗口上的位置。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Monitor {
    pub area: Area,
    pub primary: bool,
}

pub(super) fn monitors(session: &Session) -> Result<Vec<Monitor>, String> {
    let root_area = root_area(session)?;
    let listed = match session.info.randr {
        Some(version) if version >= (1, 5) => via_get_monitors(session)?,
        Some(_) => via_crtcs(session)?,
        None => Vec::new(),
    };
    // 屏幕外的部分截不到，先裁到根窗口内；裁完什么都不剩的丢掉。
    let mut clipped: Vec<Monitor> = listed
        .into_iter()
        .filter_map(|m| {
            m.area.intersect(&root_area).map(|area| Monitor {
                area,
                primary: m.primary,
            })
        })
        .collect();
    if clipped.is_empty() {
        clipped.push(Monitor {
            area: root_area,
            primary: true,
        });
    }
    Ok(clipped)
}

/// 根窗口当前的大小（RandR 改分辨率后会变，不能用连接时 setup 里的值）。
pub(super) fn root_area(session: &Session) -> Result<Area, String> {
    let geometry = session
        .conn
        .wait_for_reply(session.conn.send_request(&x::GetGeometry {
            drawable: x::Drawable::Window(session.root),
        }))
        .map_err(|e| format!("GetGeometry(root) failed: {}", super::conn::describe(&e)))?;
    Ok(Area {
        x: 0,
        y: 0,
        width: u32::from(geometry.width()),
        height: u32::from(geometry.height()),
    })
}

fn via_get_monitors(session: &Session) -> Result<Vec<Monitor>, String> {
    let reply = session
        .conn
        .wait_for_reply(session.conn.send_request(&randr::GetMonitors {
            window: session.root,
            get_active: true,
        }))
        .map_err(|e| format!("RRGetMonitors failed: {}", super::conn::describe(&e)))?;
    Ok(reply
        .monitors()
        .filter(|m| m.width() > 0 && m.height() > 0)
        .map(|m| Monitor {
            area: Area {
                x: i32::from(m.x()),
                y: i32::from(m.y()),
                width: u32::from(m.width()),
                height: u32::from(m.height()),
            },
            primary: m.primary(),
        })
        .collect())
}

fn via_crtcs(session: &Session) -> Result<Vec<Monitor>, String> {
    let conn = &session.conn;
    let resources = conn
        .wait_for_reply(conn.send_request(&randr::GetScreenResourcesCurrent {
            window: session.root,
        }))
        .map_err(|e| format!("RRGetScreenResourcesCurrent failed: {}", super::conn::describe(&e)))?;
    let primary_output = conn
        .wait_for_reply(conn.send_request(&randr::GetOutputPrimary {
            window: session.root,
        }))
        .ok()
        .map(|r| r.output());
    let stamp = resources.config_timestamp();
    let cookies: Vec<_> = resources
        .crtcs()
        .iter()
        .map(|crtc| {
            conn.send_request(&randr::GetCrtcInfo {
                crtc: *crtc,
                config_timestamp: stamp,
            })
        })
        .collect();
    let mut found = Vec::new();
    for cookie in cookies {
        let Ok(info) = conn.wait_for_reply(cookie) else {
            continue;
        };
        if info.mode().is_none() || info.width() == 0 || info.height() == 0 {
            continue;
        }
        found.push(Monitor {
            area: Area {
                x: i32::from(info.x()),
                y: i32::from(info.y()),
                width: u32::from(info.width()),
                height: u32::from(info.height()),
            },
            primary: primary_output.is_some_and(|p| info.outputs().contains(&p)),
        });
    }
    Ok(found)
}

/// 缩放倍数：X11 没有逐屏缩放，所有屏共用 `Xft.dpi / 96`。
pub(super) fn scale_factor(session: &Session) -> f32 {
    let raw = props::bytes(&session.conn, session.root, x::ATOM_RESOURCE_MANAGER);
    props::scale_from_resources(&props::text(&raw))
}

/// 截一块屏。先试 SHM，不行退回普通 GetImage。
pub(super) fn capture(session: &Session, monitor: &Monitor) -> Result<image::RgbaImage, GrabError> {
    let drawable = x::Drawable::Window(session.root);
    if let Some(result) = grab::get_image_shm(session, drawable, &monitor.area, session.root_depth) {
        return result;
    }
    grab::get_image(session, drawable, &monitor.area, session.root_visual)
}
