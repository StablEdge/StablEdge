use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::frame::{encode_binary, encode_msg, read_frame, Frame, FrameError, MAX_PAYLOAD};
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::{fields, kinds};
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_session as session;

async fn decode(bytes: &[u8]) -> Result<Frame, FrameError> {
    let mut reader = bytes;
    read_frame(&mut reader).await
}

fn samples() -> Vec<Msg> {
    vec![
        Msg::Req {
            id: 2,
            method: "skills.reload".into(),
            params: json!({"x": 1}),
            meta: Some(json!({"request_id": "r"})),
            deadline_ms: Some(500),
            blob: true,
        },
        Msg::res(2, Ok(json!({"ok": true}))),
        Msg::res(
            2,
            Err(PipeErr {
                detail: Some(json!({"origin": "o"})),
                ..PipeErr::new("C", "m")
            }),
        ),
        Msg::Chunk {
            id: 3,
            seq: 0,
            data: json!({"event": "delta"}),
        },
        Msg::End { id: 3, seq: 1 },
        Msg::Cancel { id: 3 },
        Msg::Credit { id: 3, n: 16 },
        Msg::note("ping", Value::Null),
        Msg::Hello {
            protocol_version: 1,
            pid: 7,
            sidecar_version: "v".into(),
            features: vec!["f".into()],
        },
        Msg::Ready {
            components: Map::from_iter([("me_core".into(), json!({"ok": true}))]),
        },
    ]
}

#[tokio::test]
async fn json_and_binary_frames_round_trip() {
    for msg in samples() {
        let bytes = encode_msg(&msg).expect("encode");
        assert_eq!(decode(&bytes).await.expect("decode"), Frame::Json(msg));
    }
    let bytes = encode_binary(u64::MAX - 1, 9, b"abc").expect("encode");
    let expected = Frame::Binary {
        id: u64::MAX - 1,
        seq: 9,
        bytes: b"abc".to_vec(),
    };
    assert_eq!(decode(&bytes).await.expect("decode"), expected);
}

#[tokio::test]
async fn bad_frames_are_protocol_errors() {
    let too_long = [&((MAX_PAYLOAD as u32) + 1).to_be_bytes()[..], &[0x01]].concat();
    assert!(matches!(
        decode(&too_long).await,
        Err(FrameError::Protocol(_))
    ));
    assert!(matches!(
        decode(&[0, 0, 0, 0, 0x7f]).await,
        Err(FrameError::Protocol(_))
    ));
    assert!(matches!(
        decode(&[0, 0, 0, 9, 0x01, b'{']).await,
        Err(FrameError::Protocol(_))
    ));
    assert!(matches!(
        decode(&[0, 0, 0, 2, 0x01, b'{', b'}']).await,
        Err(FrameError::Protocol(_))
    ));
    assert!(matches!(
        decode(&[0, 0, 0, 3, 0x02, 0, 0, 0]).await,
        Err(FrameError::Protocol(_))
    ));
    assert!(matches!(decode(&[]).await, Err(FrameError::Eof)));
}

#[test]
fn oversized_payloads_are_refused_at_encode() {
    let err = encode_binary(0, 0, &vec![0u8; MAX_PAYLOAD]).expect_err("too big");
    assert_eq!(err.code, codes::PROTOCOL_ERROR);
}

#[test]
fn res_without_value_reads_as_null() {
    let msg: Msg = serde_json::from_value(json!({"kind": "res", "id": 4})).expect("parse");
    assert_eq!(
        msg,
        Msg::Res {
            id: 4,
            ok: None,
            err: None
        }
    );
    let msg: Msg =
        serde_json::from_value(json!({"kind": "res", "id": 4, "ok": null})).expect("parse");
    assert_eq!(
        msg,
        Msg::Res {
            id: 4,
            ok: None,
            err: None
        }
    );
}

#[test]
fn serde_names_match_the_protocol_constants() {
    let known: HashSet<&str> = fields::ALL
        .iter()
        .chain(session::fields::ALL)
        .map(|(_, value)| *value)
        .collect();
    let kind_names: HashSet<&str> = kinds::ALL.iter().map(|(_, value)| *value).collect();
    let mut seen_kinds = HashSet::new();
    for msg in samples() {
        let Value::Object(object) = serde_json::to_value(&msg).expect("to json") else {
            panic!("frames are objects");
        };
        for (key, value) in &object {
            assert!(
                known.contains(key.as_str()),
                "field {key} is not a protocol constant"
            );
            if key == fields::ERR {
                for inner in value.as_object().expect("err object").keys() {
                    assert!(known.contains(inner.as_str()), "err field {inner}");
                }
            }
        }
        seen_kinds.insert(object[fields::KIND].as_str().expect("kind").to_owned());
    }
    let seen: HashSet<&str> = seen_kinds.iter().map(String::as_str).collect();
    assert_eq!(seen, kind_names);
}
