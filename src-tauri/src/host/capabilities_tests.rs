use std::path::{Path, PathBuf};

use serde_json::json;

use super::linux::{
    session_bus_from, wayland_target, x11_target, DisplayTarget, X11_SOCKET_DIR, X11_TCP_BASE_PORT,
};
use super::*;

#[test]
fn wire_shape_is_four_snake_case_fields() {
    let caps = HostCapabilities {
        screen_capture: ScreenCap::NoDisplay,
        agent_browser: Avail::Unavailable,
        desktop_notify: NotifyCap::NoSession,
        browser_user_session: Avail::Unavailable,
    };
    let wire = json!({
        "screen_capture": "no_display",
        "agent_browser": "unavailable",
        "desktop_notify": "no_session",
        "browser_user_session": "unavailable",
    });
    assert_eq!(serde_json::to_value(caps).unwrap(), wire);
    assert_eq!(
        serde_json::from_value::<HostCapabilities>(wire).unwrap(),
        caps
    );
}

#[test]
fn every_wire_value_reads_back() {
    let screen = [
        ("available", ScreenCap::Available),
        ("no_display", ScreenCap::NoDisplay),
        ("no_permission", ScreenCap::NoPermission),
        ("unsupported", ScreenCap::Unsupported),
    ];
    for (text, value) in screen {
        assert_eq!(serde_json::to_value(value).unwrap(), json!(text));
        assert_eq!(
            serde_json::from_value::<ScreenCap>(json!(text)).unwrap(),
            value
        );
    }
    for (text, value) in [
        ("available", Avail::Available),
        ("unavailable", Avail::Unavailable),
    ] {
        assert_eq!(serde_json::from_value::<Avail>(json!(text)).unwrap(), value);
    }
    for (text, value) in [
        ("available", NotifyCap::Available),
        ("no_session", NotifyCap::NoSession),
    ] {
        assert_eq!(
            serde_json::from_value::<NotifyCap>(json!(text)).unwrap(),
            value
        );
    }
}

#[test]
fn no_session_never_counts_monitors() {
    let mut counted = false;
    let cap = screen_from_monitors(false, || {
        counted = true;
        Ok::<usize, ()>(1)
    });
    assert_eq!(cap, ScreenCap::NoDisplay);
    assert!(
        !counted,
        "no session must not touch the monitor API (user32)"
    );
}

#[test]
fn monitors_decide_screen_capture_inside_a_session() {
    assert_eq!(
        screen_from_monitors(true, || Ok::<usize, ()>(2)),
        ScreenCap::Available
    );
    assert_eq!(
        screen_from_monitors(true, || Ok::<usize, ()>(0)),
        ScreenCap::NoDisplay
    );
    assert_eq!(
        screen_from_monitors(true, || Err::<usize, ()>(())),
        ScreenCap::NoDisplay
    );
}

#[test]
fn linux_display_without_an_implementation_is_unsupported() {
    assert_eq!(screen_from_display(false, false), ScreenCap::NoDisplay);
    assert_eq!(screen_from_display(false, true), ScreenCap::NoDisplay);
    assert_eq!(screen_from_display(true, false), ScreenCap::Unsupported);
    assert_eq!(screen_from_display(true, true), ScreenCap::Available);
}

#[test]
fn notify_and_browser_rules() {
    assert_eq!(notify_from(true), NotifyCap::Available);
    assert_eq!(notify_from(false), NotifyCap::NoSession);
    assert_eq!(agent_browser_from(true), Avail::Available);
    assert_eq!(agent_browser_from(false), Avail::Unavailable);
}

#[test]
fn user_session_needs_the_agent_browser_and_the_embedded_browser() {
    assert_eq!(
        browser_user_session_from(Avail::Available, true),
        Avail::Available
    );
    // 纯终端宿主将来有了后台 Edge：Agent 浏览器可用，用户标签与内嵌登录态仍没有（Q-262）。
    assert_eq!(
        browser_user_session_from(Avail::Available, false),
        Avail::Unavailable
    );
    assert_eq!(
        browser_user_session_from(Avail::Unavailable, true),
        Avail::Unavailable
    );
    assert_eq!(
        browser_user_session_from(Avail::Unavailable, false),
        Avail::Unavailable
    );
}

#[test]
fn this_build_reports_user_session_only_with_the_embedded_browser() {
    let caps = current();
    // Agent 浏览器：图形版总有；纯终端按本机能不能找到系统 Edge（68edab422 起按探测）。
    assert_eq!(
        caps.agent_browser,
        agent_browser_from(agent_browser_backend())
    );
    // 用户标签与内嵌登录态只有图形版有，纯终端就算探到 Edge 也没有（Q-262）。
    let user_session = if cfg!(feature = "gui") {
        Avail::Available
    } else {
        Avail::Unavailable
    };
    assert_eq!(caps.browser_user_session, user_session);
}

#[test]
fn unprobed_reports_nothing_available() {
    assert_eq!(UNPROBED.screen_capture, ScreenCap::NoDisplay);
    assert_eq!(UNPROBED.agent_browser, Avail::Unavailable);
    assert_eq!(UNPROBED.desktop_notify, NotifyCap::NoSession);
    assert_eq!(UNPROBED.browser_user_session, Avail::Unavailable);
}

#[test]
fn wayland_display_resolves_against_the_runtime_dir() {
    let runtime = PathBuf::from("/run/user/1000");
    assert_eq!(
        wayland_target("wayland-0", Some(&runtime)),
        Some(DisplayTarget::Socket(runtime.join("wayland-0")))
    );
    assert_eq!(wayland_target("wayland-0", None), None);
    assert_eq!(wayland_target("  ", Some(&runtime)), None);
}

#[test]
fn x11_display_maps_to_socket_or_tcp() {
    let local = |n: &str| DisplayTarget::Socket(Path::new(X11_SOCKET_DIR).join(n));
    assert_eq!(x11_target(":0"), Some(local("X0")));
    assert_eq!(x11_target(":1.0"), Some(local("X1")));
    assert_eq!(x11_target("unix:2"), Some(local("X2")));
    assert_eq!(
        x11_target("localhost:10.0"),
        Some(DisplayTarget::Tcp {
            host: "localhost".to_owned(),
            port: X11_TCP_BASE_PORT + 10,
        })
    );
    assert_eq!(x11_target(""), None);
    assert_eq!(x11_target("nonsense"), None);
    assert_eq!(x11_target(":x"), None);
}

#[test]
fn session_bus_needs_an_address_or_the_runtime_socket() {
    assert!(session_bus_from(
        Some("unix:path=/run/user/1000/bus"),
        || false
    ));
    assert!(!session_bus_from(Some(" "), || false));
    assert!(session_bus_from(None, || true));
    assert!(!session_bus_from(None, || false));
}
