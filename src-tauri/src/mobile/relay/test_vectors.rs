//! 测试向量：`tests/fixtures/relay/vectors.json` 是后端中转协议
//! 测试向量的逐字节拷贝，全部为公开测试值。
use serde_json::Value;

const VECTORS: &str = include_str!("../../../tests/fixtures/relay/vectors.json");

pub fn section(name: &str) -> Value {
    let all: Value = serde_json::from_str(VECTORS).expect("vectors.json");
    all[name].clone()
}

pub fn text(v: &Value, key: &str) -> String {
    match &v[key] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        other => panic!("vector {key} missing: {other}"),
    }
}

pub fn hex(v: &Value, key: &str) -> Vec<u8> {
    decode_hex(&text(v, key))
}

pub fn key32(v: &Value, key: &str) -> [u8; 32] {
    hex(v, key).try_into().expect("32 bytes")
}

pub fn decode_hex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "odd hex");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

pub fn encode_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
