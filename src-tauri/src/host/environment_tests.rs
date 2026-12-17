use std::ffi::OsString;

use super::*;

fn vars<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<OsString> + 'a {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| OsString::from(value))
    }
}

#[test]
fn ssh_needs_a_non_empty_connection_or_tty() {
    assert!(!ssh_from(vars(&[])));
    assert!(!ssh_from(vars(&[("SSH_CONNECTION", ""), ("SSH_TTY", "")])));
    assert!(ssh_from(vars(&[(
        "SSH_CONNECTION",
        "10.0.0.2 5022 10.0.0.1 22"
    )])));
    assert!(ssh_from(vars(&[("SSH_TTY", "/dev/pts/3")])));
}

#[test]
fn ssh_variable_names_match_the_tui_literals() {
    assert_eq!(SSH_VARS, ["SSH_CONNECTION", "SSH_TTY"]);
}

#[test]
fn no_gui_means_no_browser_and_no_launch() {
    let mut launched = false;
    let opened = open_if(false, "https://example.com/authorize", |_| {
        launched = true;
        Ok(())
    });
    assert!(!opened);
    assert!(!launched);
}

#[test]
fn launch_failure_degrades_to_false_without_logging_the_url() {
    let url = "https://example.com/authorize?state=SECRET_STATE_VALUE";
    let (opened, logs) =
        crate::test_support::log_capture::capture(|| open_if(true, url, |_| Err(true)));
    assert!(!opened);
    assert!(logs.contains("browser not opened"), "{logs}");
    assert!(!logs.contains("SECRET_STATE_VALUE"), "{logs}");
    assert!(open_if(true, url, |_| Ok(())));
}

#[test]
fn environment_serializes_with_snake_case_fields() {
    let value = serde_json::to_value(Environment {
        ssh: true,
        gui_session: false,
    })
    .expect("json");
    assert_eq!(
        value,
        serde_json::json!({"ssh": true, "gui_session": false})
    );
}

#[cfg(windows)]
#[test]
fn windows_session_name_decides_interactivity() {
    use super::platform::session_is_interactive;
    assert!(session_is_interactive(Some("Console")));
    assert!(session_is_interactive(Some("RDP-Tcp#3")));
    assert!(!session_is_interactive(Some("Services")));
    assert!(!session_is_interactive(Some("  ")));
    assert!(!session_is_interactive(None));
}

#[cfg(target_os = "linux")]
#[test]
fn linux_needs_a_non_blank_display_or_wayland_display() {
    use super::platform::{interactive_from, DISPLAY_VARS};
    assert_eq!(DISPLAY_VARS, ["DISPLAY", "WAYLAND_DISPLAY"]);
    assert!(!interactive_from(vars(&[])));
    assert!(!interactive_from(vars(&[
        ("DISPLAY", ""),
        ("WAYLAND_DISPLAY", "  ")
    ])));
    assert!(interactive_from(vars(&[("DISPLAY", ":0")])));
    assert!(interactive_from(vars(&[
        ("DISPLAY", ""),
        ("WAYLAND_DISPLAY", "wayland-0")
    ])));
}

#[cfg(target_os = "linux")]
#[test]
fn gtk_display_also_counts_wayland_socket_and_broadway() {
    use super::platform::{gtk_display_from, interactive_from, GTK_EXTRA_DISPLAY_VARS};
    assert_eq!(
        GTK_EXTRA_DISPLAY_VARS,
        ["WAYLAND_SOCKET", "BROADWAY_DISPLAY"]
    );
    // ssh 进来、纯文字控制台：什么都没有，或者只有空白。
    assert!(!gtk_display_from(vars(&[])));
    assert!(!gtk_display_from(vars(&[
        ("DISPLAY", " "),
        ("WAYLAND_SOCKET", "")
    ])));
    assert!(gtk_display_from(vars(&[("DISPLAY", ":0")])));
    assert!(gtk_display_from(vars(&[("WAYLAND_SOCKET", "3")])));
    assert!(gtk_display_from(vars(&[("BROADWAY_DISPLAY", ":5")])));
    // 交互会话的判断不因此变宽。
    assert!(!interactive_from(vars(&[("WAYLAND_SOCKET", "3")])));
}
