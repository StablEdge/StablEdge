use super::portal::PortalProbe;
use super::*;

const BOTH: SourceTypes = SourceTypes {
    monitor: true,
    window: true,
};

fn portal_with(monitor: bool, window: bool) -> PortalProbe {
    PortalProbe {
        version: 5,
        monitor,
        window,
        persist: true,
        cursor_hidden: true,
    }
}

#[test]
fn real_x11_wins_without_asking_the_portal() {
    let backend = choose(Ok(BOTH), || true, || panic!("portal must not be probed"));
    assert_eq!(
        backend,
        Backend::X11 {
            sources: BOTH,
            window_offscreen: true
        }
    );
    let caps = caps_of(&backend);
    assert_eq!(caps.selection, Some(Selection::List));
    assert_eq!(caps.reason, None);
}

#[test]
fn wayland_sessions_fall_through_to_the_portal() {
    let backend = choose(
        Err(Unavailable::NotX11OrXWayland),
        || unreachable!(),
        || Ok(portal_with(true, false)),
    );
    let caps = caps_of(&backend);
    assert_eq!(caps.selection, Some(Selection::SystemDialog));
    assert_eq!(
        caps.sources,
        SourceTypes {
            monitor: true,
            window: false
        }
    );
    assert!(caps.window_offscreen);
}

#[test]
fn a_portal_offering_nothing_is_unavailable() {
    let backend = choose(
        Err(Unavailable::NotX11OrXWayland),
        || unreachable!(),
        || Ok(portal_with(false, false)),
    );
    assert_eq!(caps_of(&backend).reason, Some("no_source_types"));
}

#[test]
fn the_reason_names_the_backend_that_actually_failed() {
    let wayland_without_portal = choose(
        Err(Unavailable::NotX11OrXWayland),
        || unreachable!(),
        || Err(Unavailable::NoPortal),
    );
    let caps = caps_of(&wayland_without_portal);
    assert_eq!(caps.selection, None);
    assert_eq!(caps.reason, Some("no_portal"));

    // 真 X11 会话里 X11 后端坏了：说 X11 的原因，不能说成「没有 portal」。
    let broken_x11 = choose(
        Err(Unavailable::Other("xcb connect failed".into())),
        || unreachable!(),
        || Err(Unavailable::NoPortal),
    );
    assert_eq!(caps_of(&broken_x11).reason, Some("backend_failed"));
}
