use super::*;
use crate::msg::RemoteError;

fn remote(code: &str) -> OnceError {
    OnceError::Remote(RemoteError {
        code: code.to_owned(),
        message: "boom".to_owned(),
        ..RemoteError::default()
    })
}

#[test]
fn accepted_or_dropped_connection_means_wait_for_exit() {
    assert_eq!(classify(Ok(())), Reply::Accepted);
    assert_eq!(classify(Err(OnceError::Closed)), Reply::Accepted);
}

#[test]
fn desktop_host_is_sent_to_the_tray_menu() {
    assert_eq!(
        classify(Err(remote(codes::UNSUPPORTED))),
        Reply::Refused(t("tui:cli.stopGuiHost"))
    );
}

#[test]
fn old_host_asks_for_upgrade_and_other_errors_are_shown() {
    assert_eq!(
        classify(Err(remote(codes::UNKNOWN_METHOD))),
        Reply::Refused(t!("tui:cli.stopUnsupported", flag = STOP_HOST_ARG))
    );
    let Reply::Refused(other) = classify(Err(OnceError::Io("reset".to_owned()))) else {
        panic!("写失败要报出来");
    };
    assert_eq!(other, t!("tui:cli.stopRequestFailed", error = "reset"));
}

#[test]
fn bye_text_follows_the_host_kind() {
    assert_eq!(
        bye_text(Some(true)),
        t!("tui:cli.byeHeadless", flag = STOP_HOST_ARG)
    );
    assert_eq!(bye_text(Some(false)), t("tui:cli.byeExternal"));
    // 老宿主没报 headless：按图形版说。
    assert_eq!(bye_text(None), t("tui:cli.byeExternal"));
}
