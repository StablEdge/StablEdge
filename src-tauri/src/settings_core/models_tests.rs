use super::*;

#[test]
fn sidecar_rejections_keep_code_and_message() {
    let error = ModelsError::from(SerializableError::new("MODEL_NOT_FOUND", "gone"));
    assert_eq!(
        error,
        ModelsError::Rejected {
            code: "MODEL_NOT_FOUND".to_owned(),
            message: "gone".to_owned(),
        }
    );
    assert_eq!(error.step(), None);
}

#[test]
fn steps_name_where_it_failed() {
    let http = ModelsError::Http {
        step: steps::STATUS,
        detail: "502".to_owned(),
    };
    assert_eq!(http.step(), Some("status"));
    assert_eq!(
        ModelsError::Storage("disk".to_owned()).step(),
        Some("persist")
    );
    assert_eq!(ModelsError::NotReady.step(), None);
}

#[tokio::test]
async fn push_to_a_closed_port_is_a_request_failure() {
    // 1 号端口在回环上不会有 sidecar：连不上就是 request 这一步。
    let error = push_fallback(1, &["vendor/a".to_owned()]).await.err();
    assert_eq!(error.and_then(|error| error.step()), Some("request"));
}
