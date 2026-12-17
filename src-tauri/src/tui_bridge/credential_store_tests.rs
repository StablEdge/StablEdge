use super::*;

#[test]
fn system_and_file_shapes() {
    assert_eq!(shape(&CredentialBackend::System), json!({"kind": "system"}));
    let file = CredentialBackend::File {
        path: std::path::PathBuf::from("C:\\Users\\u\\AppData\\Local\\StablEdge\\credentials"),
    };
    assert_eq!(
        shape(&file),
        json!({"kind": "file", "path": "C:\\Users\\u\\AppData\\Local\\StablEdge\\credentials"})
    );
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
