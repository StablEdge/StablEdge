use base64::Engine;
use sha2::{Digest, Sha256};

use super::*;

fn artifact(dir: &Path, bytes: &[u8]) -> Artifact {
    let path = dir.join("报告.pdf");
    std::fs::write(&path, bytes).unwrap();
    Artifact {
        name: "报告.pdf".into(),
        mime: "application/pdf".into(),
        path,
    }
}

fn chunk(device_id: &str, re: &str, download_id: &str, seq: Option<usize>) -> Frame {
    to_frame(
        re,
        serve_chunk(Source::Artifact, device_id, download_id, seq),
    )
}

fn end(device_id: &str, re: &str, download_id: &str) -> Frame {
    to_frame(re, finish(Source::Artifact, device_id, download_id))
}

#[test]
fn chunks_fit_the_outbound_frame_limit() {
    let data = base64::engine::general_purpose::STANDARD.encode(vec![0u8; CHUNK_BYTES]);
    let body = serde_json::json!({"ok": true, "seq": 999, "data": data});
    let encoded = Frame::ack_ok(&format!("req-{}", "f".repeat(40)), body).encode();
    assert!(encoded.len() < super::super::protocol::MAX_OUTBOUND_FRAME_BYTES);
}

#[test]
fn serves_chunks_that_reassemble_to_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let bytes: Vec<u8> = (0..CHUNK_BYTES * 2 + 17).map(|i| (i % 251) as u8).collect();
    let begin = begin("dev1", "r1", &artifact(dir.path(), &bytes));
    assert_eq!(begin.body["ok"], true, "{:?}", begin.body);
    assert_eq!(begin.body["chunks"], 3);
    assert_eq!(begin.body["size"], bytes.len());
    assert_eq!(begin.body["sha256"], hex(&Sha256::digest(&bytes)));
    let id = begin.body["download_id"].as_str().unwrap().to_owned();
    assert!(id.starts_with(ARTIFACT_DOWNLOAD_PREFIX));

    let mut got = Vec::new();
    for seq in 0..3 {
        let ack = chunk("dev1", "c", &id, Some(seq));
        assert_eq!(ack.body["seq"], seq);
        let part = ack.body["data"].as_str().unwrap();
        got.extend(
            base64::engine::general_purpose::STANDARD
                .decode(part)
                .unwrap(),
        );
    }
    assert_eq!(got, bytes);
    assert_eq!(chunk("dev2", "c", &id, Some(0)).body["code"], "not_found");
    assert_eq!(chunk("dev1", "c", &id, Some(3)).body["code"], "bad_request");
    assert_eq!(end("dev2", "e", &id).body["code"], "not_found");
    assert_eq!(end("dev1", "e", &id).body["ok"], true);
    let gone = chunk("dev1", "c", &id, Some(0));
    assert_eq!(gone.body["code"], "not_found");
    assert_eq!(gone.body["message"], UNKNOWN_ARTIFACT_DOWNLOAD);
}

#[test]
fn rejects_files_over_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big.bin");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(MAX_DOWNLOAD_BYTES + 1).unwrap();
    let big = Artifact {
        name: "big.bin".into(),
        mime: "application/octet-stream".into(),
        path,
    };
    let ack = begin("d", "r", &big);
    assert_eq!(ack.body["code"], "bad_request");
    assert_eq!(ack.body["message"], "too large");
    assert!(is_download_frame(DOWNLOAD_END) && !is_download_frame("file.end"));
}

#[test]
fn cloud_downloads_go_to_the_window() {
    let frame = |kind: &str, body| Frame::new(kind, body);
    let cloud = serde_json::json!({ "object_uuid": "o1" });
    assert!(is_cloud(&frame(DOWNLOAD_BEGIN, cloud)));
    let both = serde_json::json!({ "object_uuid": "o1", "artifact_id": "a1" });
    assert!(!is_cloud(&frame(DOWNLOAD_BEGIN, both)));
    let kd = serde_json::json!({ "download_id": "kd-1", "seq": 0 });
    assert!(is_cloud(&frame(DOWNLOAD_CHUNK, kd)));
    let md = serde_json::json!({ "download_id": "md-1" });
    assert!(!is_cloud(&frame(DOWNLOAD_END, md)));
}

#[test]
fn registered_cloud_content_uses_the_cloud_prefix_and_messages() {
    let bytes = vec![7u8; CHUNK_BYTES + 1];
    let body = register(Source::Cloud, "dev1", "a.txt", "text/plain", bytes.clone()).unwrap();
    let id = body["download_id"].as_str().unwrap().to_owned();
    assert!(id.starts_with(CLOUD_DOWNLOAD_PREFIX));
    let probe = Frame::new(DOWNLOAD_CHUNK, serde_json::json!({ "download_id": id }));
    assert!(is_cloud(&probe));
    assert_eq!(body["chunks"], 2);
    assert_eq!(body["chunk_size"], CHUNK_BYTES);
    assert_eq!(body["sha256"], hex(&Sha256::digest(&bytes)));
    assert_eq!(
        serve_chunk(Source::Cloud, "dev2", &id, Some(0)),
        Err((ACK_NOT_FOUND, UNKNOWN_CLOUD_DOWNLOAD))
    );
    assert_eq!(
        serve_chunk(Source::Cloud, "dev1", &id, Some(2)),
        Err((ACK_BAD_REQUEST, MSG_SEQ))
    );
    assert_eq!(
        serve_chunk(Source::Cloud, "dev1", &id, None),
        Err((ACK_BAD_REQUEST, MSG_SEQ))
    );
    assert!(serve_chunk(Source::Cloud, "dev1", &id, Some(1)).is_ok());
    assert_eq!(
        finish(Source::Cloud, "dev2", &id),
        Err((ACK_NOT_FOUND, UNKNOWN_CLOUD_DOWNLOAD))
    );
    assert_eq!(
        finish(Source::Cloud, "dev1", &id),
        Ok(serde_json::json!({}))
    );
    assert_eq!(
        finish(Source::Cloud, "dev1", &id),
        Err((ACK_NOT_FOUND, UNKNOWN_CLOUD_DOWNLOAD))
    );
}

#[test]
fn empty_cloud_files_still_serve_chunk_zero_like_the_window() {
    let body = register(Source::Cloud, "dev1", "empty.txt", "text/plain", Vec::new()).unwrap();
    let id = body["download_id"].as_str().unwrap().to_owned();
    assert_eq!(body["chunks"], 0);
    let first = serve_chunk(Source::Cloud, "dev1", &id, Some(0)).unwrap();
    assert_eq!(first["data"], "");
    assert!(serve_chunk(Source::Cloud, "dev1", &id, Some(1)).is_err());
    finish(Source::Cloud, "dev1", &id).unwrap();
}

#[test]
fn seq_must_be_a_non_negative_integer() {
    assert_eq!(seq_of(&serde_json::json!({ "seq": 2 })), Some(2));
    assert_eq!(seq_of(&serde_json::json!({ "seq": -1 })), None);
    assert_eq!(seq_of(&serde_json::json!({ "seq": 1.5 })), None);
    assert_eq!(seq_of(&serde_json::json!({})), None);
}
