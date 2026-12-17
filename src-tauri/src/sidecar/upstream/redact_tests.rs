use super::*;

const KEY: &str = "sk-live-0123456789";
const PIECE: &str = "Bearer sk-live-0123456789";

fn secrets() -> Vec<SecretHeader> {
    vec![
        SecretHeader::new(KEY.to_owned()),
        SecretHeader::new(PIECE.to_owned()),
        SecretHeader::new(String::new()),
    ]
}

/// 按给定切点把 `text` 拆块喂进去，拼回全部输出。
fn run(text: &str, cuts: &[usize]) -> String {
    let mut redactor = Redactor::new(&secrets());
    let mut out = Vec::new();
    let mut start = 0;
    for &cut in cuts.iter().chain([text.len()].iter()) {
        out.extend(redactor.push(&text.as_bytes()[start..cut]));
        start = cut;
    }
    out.extend(redactor.finish());
    String::from_utf8(out).expect("utf8")
}

#[test]
fn whole_and_split_secrets_are_masked_at_every_cut() {
    let text = format!("error: Incorrect API key {KEY}; header was {PIECE}. bye");
    let expected = "error: Incorrect API key ***; header was ***. bye";
    for cut in 0..=text.len() {
        assert_eq!(run(&text, &[cut]), expected, "cut at {cut}");
    }
    // 每个字节一块。
    let every: Vec<usize> = (1..text.len()).collect();
    assert_eq!(run(&text, &every), expected);
}

#[test]
fn nothing_is_held_back_without_secrets() {
    let mut redactor = Redactor::new(&[]);
    assert!(redactor.is_passthrough());
    assert_eq!(redactor.push(b"abc"), b"abc");
    assert!(redactor.finish().is_empty());
    assert_eq!(redactor.redact_str("x"), "x");
}

#[test]
fn header_values_are_masked() {
    let redactor = Redactor::new(&secrets());
    assert_eq!(redactor.redact_str(&format!("k={KEY}")), "k=***");
}

#[test]
fn text_without_secrets_comes_out_unchanged() {
    let text = "data: {\"delta\":\"sk-live-01 is not the key\"}\n\n";
    assert_eq!(run(text, &[3, 17, 30]), text);
}
