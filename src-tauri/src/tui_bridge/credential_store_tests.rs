use super::*;

/// 两平台各自的凭据目录样例（Linux 线与 Windows 线原先各写一份，合并后按平台取）。
#[cfg(windows)]
const SAMPLE_PATH: &str = "C:\\Users\\u\\AppData\\Local\\StablEdge\\credentials";
#[cfg(not(windows))]
const SAMPLE_PATH: &str = "/home/u/.config/StablEdge/credentials";

#[test]
fn system_and_file_shapes() {
    assert_eq!(shape(&CredentialBackend::System), json!({"kind": "system"}));
    let file = CredentialBackend::File {
        path: std::path::PathBuf::from(SAMPLE_PATH),
    };
    assert_eq!(shape(&file), json!({"kind": "file", "path": SAMPLE_PATH}));
    assert_eq!(
        current(true),
        json!({"kind": KIND_SYSTEM}),
        "unit tests never use files"
    );
}

#[test]
fn system_store_follows_the_chosen_backend() {
    let file = CredentialBackend::File {
        path: std::path::PathBuf::from("/p"),
    };
    assert_eq!(system_store(&file), SYSTEM_STORE_UNAVAILABLE);
    assert_eq!(
        system_store(&CredentialBackend::System),
        SYSTEM_STORE_AVAILABLE
    );
}

#[test]
fn unsaved_session_is_spelled_out() {
    let file = json!({"kind": "file", "path": "/p"});
    assert_eq!(with_save_state(file.clone(), None), file);
    assert_eq!(
        with_save_state(file, Some("no_space")),
        json!({"kind": "file", "path": "/p", "session_saved": false, "save_error": "no_space"})
    );
}

#[test]
fn unlock_offer_only_rides_on_file_storage() {
    let file = CredentialBackend::File {
        path: std::path::PathBuf::from("/p"),
    };
    let base = shape(&file);
    assert_eq!(
        with_unlock_offer(base.clone(), &file, Some("terminal")),
        json!({"kind": "file", "path": "/p", "keyring_unlock": "terminal"})
    );
    assert_eq!(with_unlock_offer(base.clone(), &file, None), base);
    let system = shape(&CredentialBackend::System);
    assert_eq!(
        with_unlock_offer(system.clone(), &CredentialBackend::System, Some("terminal")),
        system
    );
}
