use serde_json::json;

use super::super::ack::code;
use super::*;
use crate::kb_client::signed_out_for_tests;

const DEVICE: &str = "dev-kd";

async fn call(kind: &str, body: Value) -> Ack {
    handle_with(&signed_out_for_tests(), DEVICE, kind, &body).await
}

#[test]
fn only_download_frames_are_routed_here() {
    assert!(is_download(download::DOWNLOAD_BEGIN));
    assert!(is_download(download::DOWNLOAD_CHUNK));
    assert!(is_download(download::DOWNLOAD_END));
    assert!(!is_download("file.upload.begin"));
}

#[tokio::test]
async fn begin_without_an_object_is_a_bad_request_before_sign_in() {
    let fail = call(download::DOWNLOAD_BEGIN, json!({}))
        .await
        .expect_err("empty uuid");
    assert_eq!(fail.code, code::BAD_REQUEST);
    assert_eq!(fail.message, "object_uuid is required");
}

#[tokio::test]
async fn begin_while_signed_out_answers_desktop_unavailable() {
    let fail = call(download::DOWNLOAD_BEGIN, json!({ "object_uuid": "o1" }))
        .await
        .expect_err("signed out");
    assert_eq!(fail.code, code::DESKTOP_UNAVAILABLE);
    assert_eq!(fail.message, "电脑上没有登录云端账号");
}

#[tokio::test]
async fn unknown_downloads_answer_like_the_window() {
    for kind in [download::DOWNLOAD_CHUNK, download::DOWNLOAD_END] {
        let fail = call(kind, json!({ "download_id": "kd-missing", "seq": 0 }))
            .await
            .expect_err(kind);
        assert_eq!(fail.code, code::NOT_FOUND, "{kind}");
        assert_eq!(fail.message, "unknown download", "{kind}");
    }
}

#[tokio::test]
async fn registered_content_is_served_and_released_for_its_own_device() {
    let body = download::register(
        Source::Cloud,
        DEVICE,
        "n.md",
        "text/markdown",
        b"hi".to_vec(),
    )
    .expect("registered");
    let id = body["download_id"].as_str().expect("id").to_owned();
    let chunk = call(
        download::DOWNLOAD_CHUNK,
        json!({ "download_id": id, "seq": 0 }),
    )
    .await
    .expect("chunk");
    assert_eq!(chunk["seq"], 0);
    assert_eq!(chunk["data"], "aGk=");
    let out_of_range = call(
        download::DOWNLOAD_CHUNK,
        json!({ "download_id": id, "seq": 1 }),
    )
    .await
    .expect_err("seq");
    assert_eq!(out_of_range.code, code::BAD_REQUEST);
    let other = handle_with(
        &signed_out_for_tests(),
        "dev-other",
        download::DOWNLOAD_END,
        &json!({ "download_id": id }),
    )
    .await
    .expect_err("other device");
    assert_eq!(other.code, code::NOT_FOUND);
    let end = call(download::DOWNLOAD_END, json!({ "download_id": id }))
        .await
        .expect("end");
    assert_eq!(end, json!({}));
}
