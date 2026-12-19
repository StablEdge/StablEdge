//! 验签。测试文件的来历和「各种组合该得到什么」见 `tests/fixtures/README.md`。

use super::*;
use crate::test_support::{
    TempDir, FAKE_DEB, FAKE_DEB_PUBKEY, FAKE_DEB_SIG, FAKE_RPM, FAKE_RPM_PUBKEY, FAKE_RPM_SIG,
    PAYLOAD, PUBKEY_A, PUBKEY_B, PUBKEY_C, SIG_A, SIG_C_LEGACY, SIG_C_PREHASHED,
};

/// 被改的那个字节的位置（正中间）和改法（最低位翻转）。
const TAMPERED_INDEX: usize = 2049;
const TAMPER_MASK: u8 = 0x01;
/// 一次只给验签一小块，确认结果和块怎么切无关。
const TINY_CHUNK: usize = 7;

fn outcome_of(pubkey: &str, signature: &str, data: &[u8]) -> Option<Outcome> {
    verify_stream(pubkey, signature, data)
        .err()
        .map(|failure| failure.outcome)
}

/// 每次最多给 `TINY_CHUNK` 个字节的读取器。
struct Trickle<'a>(&'a [u8]);

impl Read for Trickle<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.0.len().min(buffer.len()).min(TINY_CHUNK);
        let (now, later) = self.0.split_at(count);
        buffer
            .get_mut(..count)
            .unwrap_or_default()
            .copy_from_slice(now);
        self.0 = later;
        Ok(count)
    }
}

/// 读到一半出错的读取器。
struct Broken;

impl Read for Broken {
    fn read(&mut self, _buffer: &mut [u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other("坏了"))
    }
}

#[test]
fn signatures_have_no_trailing_newline() {
    // 进仓库时被换行转换动过的话，后面的用例会以别的理由失败；先在这里说清楚。
    for text in [
        PUBKEY_A,
        PUBKEY_B,
        PUBKEY_C,
        SIG_A,
        SIG_C_PREHASHED,
        SIG_C_LEGACY,
    ] {
        assert!(!text.ends_with('\n') && !text.contains('\r'));
    }
}

#[test]
fn release_tool_signature_verifies() {
    assert_eq!(outcome_of(PUBKEY_A, SIG_A, PAYLOAD), None);
}

#[test]
fn script_made_prehashed_signature_verifies() {
    assert_eq!(outcome_of(PUBKEY_C, SIG_C_PREHASHED, PAYLOAD), None);
}

#[test]
fn result_does_not_depend_on_how_the_data_is_chunked() {
    assert_eq!(verify_stream(PUBKEY_A, SIG_A, Trickle(PAYLOAD)), Ok(()));
}

#[test]
fn one_flipped_bit_is_a_bad_signature() {
    let mut tampered = PAYLOAD.to_vec();
    let byte = tampered.get_mut(TAMPERED_INDEX).expect("测试文件应当够长");
    *byte ^= TAMPER_MASK;
    assert_eq!(
        outcome_of(PUBKEY_A, SIG_A, &tampered),
        Some(Outcome::BadSignature)
    );
}

#[test]
fn truncated_and_extended_data_are_bad_signatures() {
    let shorter = PAYLOAD.get(..PAYLOAD.len() - 1).expect("测试文件不应为空");
    assert_eq!(
        outcome_of(PUBKEY_A, SIG_A, shorter),
        Some(Outcome::BadSignature)
    );
    let mut longer = PAYLOAD.to_vec();
    longer.push(0);
    assert_eq!(
        outcome_of(PUBKEY_A, SIG_A, &longer),
        Some(Outcome::BadSignature)
    );
    assert_eq!(
        outcome_of(PUBKEY_A, SIG_A, b""),
        Some(Outcome::BadSignature)
    );
}

#[test]
fn signature_from_another_key_is_unknown_key() {
    assert_eq!(
        outcome_of(PUBKEY_B, SIG_A, PAYLOAD),
        Some(Outcome::UnknownKey)
    );
    assert_eq!(
        outcome_of(PUBKEY_A, SIG_C_PREHASHED, PAYLOAD),
        Some(Outcome::UnknownKey)
    );
}

#[test]
fn legacy_format_is_a_bad_signature_even_from_the_right_key() {
    // 同一把钥匙的预哈希签名验得过（上面有用例），所以这里被拒只能是因为格式。
    assert_eq!(
        outcome_of(PUBKEY_C, SIG_C_LEGACY, PAYLOAD),
        Some(Outcome::BadSignature)
    );
}

#[test]
fn signature_for_a_different_file_is_a_bad_signature() {
    assert_eq!(
        outcome_of(FAKE_DEB_PUBKEY, FAKE_DEB_SIG, PAYLOAD),
        Some(Outcome::BadSignature)
    );
}

#[test]
fn garbage_signature_strings_are_bad_signatures() {
    let not_minisign = STANDARD.encode("just some text");
    let one_line_only = STANDARD.encode("untrusted comment: x\n");
    let not_utf8 = STANDARD.encode([0xFFu8, 0xFE, 0xFD]);
    for signature in [
        "",
        "not base64 at all!",
        "AAAA",
        not_minisign.as_str(),
        one_line_only.as_str(),
        not_utf8.as_str(),
        // 把公钥当签名传。
        PUBKEY_A,
    ] {
        assert_eq!(
            outcome_of(PUBKEY_A, signature, PAYLOAD),
            Some(Outcome::BadSignature),
            "{signature:?}"
        );
    }
}

#[test]
fn unusable_builtin_key_is_a_system_problem_not_a_bad_signature() {
    let not_a_key = STANDARD.encode("untrusted comment: x\nAAAA\n");
    for pubkey in ["", "not base64 at all!", not_a_key.as_str(), SIG_A] {
        assert_eq!(
            outcome_of(pubkey, SIG_A, PAYLOAD),
            Some(Outcome::BadSystemState),
            "{pubkey:?}"
        );
    }
}

#[test]
fn read_error_is_reported_as_unreadable() {
    let failure = verify_stream(PUBKEY_A, SIG_A, Broken).expect_err("应当失败");
    assert_eq!(failure.outcome, Outcome::BadSystemState);
}

#[test]
fn flow_fixtures_verify_with_their_own_keys_only() {
    assert_eq!(outcome_of(FAKE_DEB_PUBKEY, FAKE_DEB_SIG, FAKE_DEB), None);
    assert_eq!(outcome_of(FAKE_RPM_PUBKEY, FAKE_RPM_SIG, FAKE_RPM), None);
    assert_eq!(
        outcome_of(FAKE_DEB_PUBKEY, FAKE_RPM_SIG, FAKE_RPM),
        Some(Outcome::UnknownKey)
    );
}

#[test]
fn verify_file_reads_the_file_and_reports_a_missing_one() {
    let dir = TempDir::new();
    let path = dir.path().join("package.bin");
    std::fs::write(&path, PAYLOAD).expect("建不了文件");
    assert_eq!(verify_file(PUBKEY_A, SIG_A, &path), Ok(()));
    let failure = verify_file(PUBKEY_A, SIG_A, &dir.path().join("missing")).expect_err("应当失败");
    assert_eq!(failure.outcome, Outcome::BadSystemState);
}
