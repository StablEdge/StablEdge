use std::collections::HashSet;

use super::super::{
    sidecar_pipe_codes, sidecar_pipe_http as http, sidecar_pipe_session as session,
    sidecar_pipe_upstream as upstream,
};
use super::*;

#[test]
fn wire_values_are_locked() {
    assert_eq!(frame::LEN_PREFIX_BYTES, 4);
    assert_eq!((frame::TYPE_JSON, frame::TYPE_BINARY), (0x01, 0x02));
    assert_eq!((frame::BINARY_ID_BYTES, frame::BINARY_SEQ_BYTES), (8, 4));
    assert_eq!(frame::MAX_PAYLOAD_BYTES, 8 * 1024 * 1024);
    assert_eq!(flow::STREAM_WINDOW_FRAMES, 32);
    assert_eq!(flow::HEARTBEAT_INTERVAL_MS, 10_000);
    assert_eq!(flow::HEARTBEAT_MAX_MISSES, 3);
    assert_eq!(methods::NET_UPSTREAM, "net.upstream");
}

// 长度头装得下单帧上限、一块二进制加块头不超单帧上限、两端 id 奇偶不同：编译期就卡住。
const _: () = {
    assert!(frame::MAX_PAYLOAD_BYTES < (1u64 << (frame::LEN_PREFIX_BYTES * 8)));
    assert!(
        flow::BINARY_CHUNK_BYTES + frame::BINARY_ID_BYTES + frame::BINARY_SEQ_BYTES
            < frame::MAX_PAYLOAD_BYTES
    );
    assert!(flow::HOST_ID_PARITY != flow::SIDECAR_ID_PARITY);
    // 组件 start 超时必须落在等 ready 的预算里，否则慢组件会拖超握手。
    assert!(session::timing::COMPONENT_START_TIMEOUT_MS < session::timing::READY_TIMEOUT_MS);
};

fn assert_unique(table: &[(&str, &str)]) {
    let names: HashSet<_> = table.iter().map(|(name, _)| name).collect();
    let values: HashSet<_> = table.iter().map(|(_, value)| value).collect();
    assert_eq!(names.len(), table.len());
    assert_eq!(values.len(), table.len());
}

#[test]
fn tables_have_unique_names_and_values() {
    for table in [
        kinds::ALL,
        sidecar_pipe_codes::ALL,
        upstream::fields::ALL,
        http::fields::ALL,
        session::env::ALL,
    ] {
        assert_unique(table);
    }
    // 生成到 Python 时两张字段表、两张方法表各自共用一个前缀，合起来也要不重。
    assert_unique(&[fields::ALL, session::fields::ALL].concat());
    assert_unique(&[methods::ALL, session::methods::ALL, http::methods::ALL].concat());
    let tables = [NUMBERS, session::NUMBERS, upstream::NUMBERS, http::NUMBERS];
    let numbers: HashSet<_> = tables
        .iter()
        .flat_map(|t| t.iter().map(|(n, _)| n))
        .collect();
    assert_eq!(numbers.len(), tables.iter().map(|t| t.len()).sum::<usize>());
}

#[test]
fn error_codes_are_upper_snake_case() {
    for (_, code) in sidecar_pipe_codes::ALL {
        assert!(
            code.chars()
                .all(|c| c.is_ascii_uppercase() || c == '_' || c.is_ascii_digit()),
            "{code}"
        );
    }
}
