use super::*;

fn frame(kind: &str, body: serde_json::Value) -> Frame {
    let mut frame = Frame::new(kind, body);
    frame.id = format!("req-{kind}");
    frame
}

fn send_file(device: &str, bytes: &[u8], inbox: &Path) -> String {
    let begin = handle(
        device,
        &frame(
            FILE_BEGIN,
            serde_json::json!({"name": "../a/报告.pdf", "size": bytes.len(), "mime": "application/pdf"}),
        ),
        inbox,
    );
    assert_eq!(begin.body["ok"], true, "{:?}", begin.body);
    assert_eq!(begin.body["chunk_size"], CHUNK_BYTES);
    let file_id = begin.body["file_id"].as_str().unwrap().to_owned();
    for (seq, part) in bytes.chunks(CHUNK_BYTES).enumerate().rev() {
        let data = base64::engine::general_purpose::STANDARD.encode(part);
        let ack = handle(
            device,
            &frame(
                FILE_CHUNK,
                serde_json::json!({"file_id": file_id, "seq": seq, "data": data}),
            ),
            inbox,
        );
        assert_eq!(ack.body["seq"], seq);
    }
    file_id
}

#[test]
fn chunks_fit_the_inbound_frame_limit() {
    let data = base64::engine::general_purpose::STANDARD.encode(vec![0u8; CHUNK_BYTES]);
    let body =
        serde_json::json!({"file_id": format!("mf-{}", "f".repeat(32)), "seq": 999, "data": data});
    let encoded = Frame::new(FILE_CHUNK, body).encode();
    assert!(encoded.len() < super::super::protocol::MAX_INBOUND_FRAME_BYTES);
}

#[test]
fn receives_verifies_and_hands_over_once() {
    let inbox = tempfile::tempdir().unwrap();
    let bytes: Vec<u8> = (0..CHUNK_BYTES * 2 + 17).map(|i| (i % 251) as u8).collect();
    let file_id = send_file("dev1", &bytes, inbox.path());
    let bad = handle(
        "dev1",
        &frame(
            FILE_END,
            serde_json::json!({"file_id": file_id, "sha256": "00"}),
        ),
        inbox.path(),
    );
    assert_eq!(bad.body["code"], "bad_request");

    let file_id = send_file("dev1", &bytes, inbox.path());
    let sha = hex(&Sha256::digest(&bytes));
    let ok = handle(
        "dev1",
        &frame(
            FILE_END,
            serde_json::json!({"file_id": file_id, "sha256": sha.to_uppercase()}),
        ),
        inbox.path(),
    );
    assert_eq!(ok.body["ok"], true, "{:?}", ok.body);

    assert!(take("dev2", std::slice::from_ref(&file_id)).is_err());
    let got = take("dev1", std::slice::from_ref(&file_id)).unwrap();
    assert_eq!(got[0].name, "报告.pdf");
    assert_eq!(std::fs::read(&got[0].path).unwrap(), bytes);
    assert!(take("dev1", &[file_id]).is_err());

    // kb.upload 的单个 file_id。
    let file_id = send_file("dev1", &bytes, inbox.path());
    let sha = hex(&Sha256::digest(&bytes));
    let end = serde_json::json!({"file_id": file_id, "sha256": sha});
    handle("dev1", &frame(FILE_END, end), inbox.path());
    let mut body = serde_json::json!({"parent_uuid": "p", "file_id": file_id});
    resolve_attachments("dev1", &mut body).unwrap();
    assert_eq!(body["file"]["name"], "报告.pdf");
    assert!(resolve_attachments("dev1", &mut body).is_err());
}

#[test]
fn rejects_oversize_missing_chunks_and_bad_lengths() {
    let inbox = tempfile::tempdir().unwrap();
    let too_big = handle(
        "d",
        &frame(
            FILE_BEGIN,
            serde_json::json!({"name": "x", "size": MAX_FILE_BYTES + 1}),
        ),
        inbox.path(),
    );
    assert_eq!(too_big.body["code"], "bad_request");

    let begin = handle(
        "d",
        &frame(FILE_BEGIN, serde_json::json!({"name": "x", "size": 10})),
        inbox.path(),
    );
    let file_id = begin.body["file_id"].as_str().unwrap().to_owned();
    let short = base64::engine::general_purpose::STANDARD.encode([1u8; 3]);
    let wrong = handle(
        "d",
        &frame(
            FILE_CHUNK,
            serde_json::json!({"file_id": file_id, "seq": 0, "data": short}),
        ),
        inbox.path(),
    );
    assert_eq!(wrong.body["code"], "bad_request");
    let other = handle(
        "e",
        &frame(
            FILE_CHUNK,
            serde_json::json!({"file_id": file_id, "seq": 0, "data": short}),
        ),
        inbox.path(),
    );
    assert_eq!(other.body["code"], "not_found");
    let early = handle(
        "d",
        &frame(
            FILE_END,
            serde_json::json!({"file_id": file_id, "sha256": ""}),
        ),
        inbox.path(),
    );
    assert_eq!(early.body["code"], "bad_request");
}
