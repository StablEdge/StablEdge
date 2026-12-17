//! 流式判定与整份 `decode_text` 的一致性测试。

use super::*;
use crate::security::text_encoding::decode_text;
use std::io::Cursor;

/// 覆盖逐字节、跨多字节字符边界与正式块大小。
const CHUNK_SIZES: [usize; 5] = [1, 2, 3, 7, ENCODING_DETECT_CHUNK_BYTES];
const RANDOM_CASES: usize = 64;
const RANDOM_MAX_LEN: usize = 300;
const SEED: u64 = 0x9E37_79B9_7F4A_7C15;
const CJK_SAMPLE: &str = "中文注释，编码判定。你好世界！";

/// 不引入 rand 依赖的确定性伪随机。
struct XorShift(u64);

impl XorShift {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, bound: usize) -> usize {
        (self.next_u64() % bound as u64) as usize
    }
}

fn gbk(text: &str) -> Vec<u8> {
    encoding_rs::GBK.encode(text).0.into_owned()
}

fn expected(bytes: &[u8]) -> Option<TextEncoding> {
    decode_text(bytes).map(|(_, encoding)| encoding)
}

fn assert_matches_whole(bytes: &[u8]) {
    let want = expected(bytes);
    for chunk in CHUNK_SIZES {
        let got = detect_sync(&mut Cursor::new(bytes), chunk).unwrap();
        assert_eq!(got, want, "chunk={chunk} len={}", bytes.len());
    }
}

fn random_text(rng: &mut XorShift, len: usize) -> String {
    let chars: Vec<char> = CJK_SAMPLE.chars().chain("abc xyz\n".chars()).collect();
    (0..len).map(|_| chars[rng.below(chars.len())]).collect()
}

#[test]
fn random_bytes_match_whole_decode() {
    let mut rng = XorShift(SEED);
    for _ in 0..RANDOM_CASES {
        let len = rng.below(RANDOM_MAX_LEN);
        let bytes: Vec<u8> = (0..len).map(|_| rng.next_u64() as u8).collect();
        assert_matches_whole(&bytes);
        // 高位字节为主的随机串更容易落在 GBK 合法区间。
        let high: Vec<u8> = (0..len).map(|_| (rng.next_u64() as u8) | 0x80).collect();
        assert_matches_whole(&high);
    }
}

#[test]
fn random_utf8_and_gbk_text_match_whole_decode() {
    let mut rng = XorShift(SEED ^ 1);
    for _ in 0..RANDOM_CASES {
        let len = rng.below(RANDOM_MAX_LEN);
        let text = random_text(&mut rng, len);
        assert_matches_whole(text.as_bytes());
        assert_matches_whole(&gbk(&text));
        // 随机截断：末尾可能留下不完整字符。
        let utf8 = text.as_bytes();
        let cut = rng.below(utf8.len() + 1);
        assert_matches_whole(&utf8[..cut]);
        let gbk_bytes = gbk(&text);
        let cut = rng.below(gbk_bytes.len() + 1);
        assert_matches_whole(&gbk_bytes[..cut]);
    }
}

#[test]
fn utf8_multibyte_across_chunks_is_utf8() {
    let bytes = "a中😀b文".as_bytes();
    for chunk in CHUNK_SIZES {
        let got = detect_sync(&mut Cursor::new(bytes), chunk).unwrap();
        assert_eq!(got, Some(TextEncoding::Utf8), "chunk={chunk}");
    }
}

#[test]
fn truncated_trailing_char_matches_whole_decode() {
    let full = "abc中".as_bytes();
    let truncated = &full[..full.len() - 1];
    assert_matches_whole(truncated);
    assert_matches_whole(&[b'a', 0xF0, 0x9F, 0x98]);
    assert_matches_whole(&gbk("尾")[..1]);
}

#[test]
fn nul_bytes_follow_decode_text_rules() {
    assert_matches_whole(b"ab\0cd");
    let mut gbk_with_nul = gbk("中文");
    gbk_with_nul.push(0);
    assert_matches_whole(&gbk_with_nul);
    assert_eq!(
        detect_sync(&mut Cursor::new(&gbk_with_nul), 1).unwrap(),
        None
    );
}

#[test]
fn empty_and_ascii_are_utf8() {
    assert_eq!(
        detect_encoding_streaming(&mut Cursor::new(Vec::<u8>::new())).unwrap(),
        Some(TextEncoding::Utf8)
    );
    assert_eq!(
        detect_encoding_streaming(&mut Cursor::new(b"int main(void);\n".to_vec())).unwrap(),
        Some(TextEncoding::Utf8)
    );
}

#[test]
fn gbk_after_ascii_prefix_beyond_first_chunk_is_gbk() {
    let mut bytes = vec![b'x'; ENCODING_DETECT_CHUNK_BYTES + 5];
    bytes.extend(gbk("/* 后面才有中文 */"));
    assert_eq!(
        detect_encoding_streaming(&mut Cursor::new(&bytes)).unwrap(),
        Some(TextEncoding::Gbk)
    );
    assert_matches_whole(&bytes);
}

#[test]
fn async_detection_matches_sync() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let mut bytes = vec![b'y'; ENCODING_DETECT_CHUNK_BYTES];
    bytes.extend(gbk("异步"));
    for chunk in CHUNK_SIZES {
        let got = runtime
            .block_on(detect_async(&mut Cursor::new(bytes.clone()), chunk))
            .unwrap();
        assert_eq!(got, Some(TextEncoding::Gbk), "chunk={chunk}");
    }
}

#[test]
fn encode_like_existing_file_follows_file_encoding() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("missing.c");
    assert_eq!(
        encode_like_existing_file(&missing, "新文件").unwrap(),
        "新文件".as_bytes()
    );
    let gbk_file = dir.path().join("gbk.c");
    std::fs::write(&gbk_file, gbk("// 旧注释\n")).unwrap();
    assert_eq!(
        encode_like_existing_file(&gbk_file, "// 新注释\n").unwrap(),
        gbk("// 新注释\n")
    );
    assert!(encode_like_existing_file(&gbk_file, "表情😀").is_err());
}

/// UTF-8 BOM 编码字节。
const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";
/// UTF-16LE BOM 编码字节。
const UTF16LE_BOM: &[u8] = b"\xFF\xFE";

fn agent_write(path: &Path, content: &str) -> AgentTextWrite {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    runtime
        .block_on(encode_for_agent_write(path.to_str().unwrap(), content))
        .unwrap()
}

fn write_existing(name: &str, bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(name);
    std::fs::write(&path, bytes).unwrap();
    (dir, path)
}

fn utf16le(text: &str) -> Vec<u8> {
    let mut bytes = UTF16LE_BOM.to_vec();
    bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    bytes
}

#[test]
fn agent_write_crlf_file_with_lf_content_becomes_all_crlf() {
    let (_dir, path) = write_existing("page.html", b"<a>\r\n<b>\r\n");
    let got = agent_write(&path, "<a>\r\n<new>\n<b>\n");
    assert_eq!(got.bytes, b"<a>\r\n<new>\r\n<b>\r\n");
    assert_eq!(got.before.as_deref(), Some(&b"<a>\r\n<b>\r\n"[..]));
}

#[test]
fn agent_write_lf_file_with_crlf_content_becomes_all_lf() {
    let (_dir, path) = write_existing("a.rs", b"fn a() {}\nfn b() {}\n");
    let got = agent_write(&path, "fn a() {}\r\nfn c() {}\r\nfn b() {}\n");
    assert_eq!(got.bytes, b"fn a() {}\nfn c() {}\nfn b() {}\n");
}

#[test]
fn agent_write_mixed_file_follows_majority() {
    let (_dir, path) = write_existing("mixed.txt", b"1\r\n2\r\n3\n");
    assert_eq!(agent_write(&path, "x\ny\r\n").bytes, b"x\r\ny\r\n");
    let (_dir, path) = write_existing("tie.txt", b"1\r\n2\n");
    assert_eq!(agent_write(&path, "x\ny\r\n").bytes, b"x\ny\r\n");
}

#[test]
fn agent_write_new_file_is_written_verbatim() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.txt");
    let got = agent_write(&path, "a\r\nb\nc");
    assert_eq!(got.bytes, b"a\r\nb\nc");
    assert_eq!(got.before.as_deref(), Some(&b""[..]));
}

#[test]
fn agent_write_empty_or_newline_free_file_keeps_content() {
    let (_dir, path) = write_existing("empty.txt", b"");
    assert_eq!(agent_write(&path, "a\r\nb\n").bytes, b"a\r\nb\n");
    let (_dir, path) = write_existing("one.txt", b"single line");
    assert_eq!(agent_write(&path, "a\r\nb\n").bytes, b"a\r\nb\n");
}

#[test]
fn agent_write_gbk_and_utf8_bom_files_align_line_endings() {
    let (_dir, path) = write_existing("gbk.c", &gbk("/* 旧 */\r\nint a;\r\n"));
    assert_eq!(
        agent_write(&path, "/* 新 */\nint a;\n").bytes,
        gbk("/* 新 */\r\nint a;\r\n")
    );
    let mut bom_file = UTF8_BOM.to_vec();
    bom_file.extend_from_slice(b"x\r\ny\r\n");
    let (_dir, path) = write_existing("bom.txt", &bom_file);
    // 编码保持逻辑不补 BOM：BOM 由调用方随内容带回（读取时保留为 U+FEFF）。
    let got = agent_write(&path, "\u{FEFF}x\nz\n");
    let mut want = UTF8_BOM.to_vec();
    want.extend_from_slice(b"x\r\nz\r\n");
    assert_eq!(got.bytes, want);
}

/// 含中文注释的 PowerShell 脚本；PS 5.1 按 GBK 读无 BOM 的 UTF-8 会把注释后的换行吞掉。
const PS1_CJK: &str = "# 中文注释。\n$root = 'X'\n";

fn with_bom(bytes: &[u8]) -> Vec<u8> {
    let mut out = UTF8_BOM.to_vec();
    out.extend_from_slice(bytes);
    out
}

#[test]
fn agent_write_new_powershell_script_with_cjk_gets_bom() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "new.ps1",
        "Mod.psm1",
        "data.psd1",
        "UPPER.PS1",
        "Mixed.Psm1",
    ] {
        let got = agent_write(&dir.path().join(name), PS1_CJK);
        assert_eq!(got.bytes, with_bom(PS1_CJK.as_bytes()), "{name}");
    }
}

#[test]
fn agent_write_existing_utf8_powershell_script_gets_bom() {
    let (_dir, path) = write_existing("ascii.ps1", b"$a = 1\n");
    let want = with_bom(PS1_CJK.as_bytes());
    assert_eq!(agent_write(&path, PS1_CJK).bytes, want);
    // 原文件已带 BOM，modify 读回的内容以 U+FEFF 开头：不叠第二个 BOM。
    let (_dir, path) = write_existing("bom.ps1", &want);
    let content = format!("\u{FEFF}{PS1_CJK}");
    assert_eq!(agent_write(&path, &content).bytes, want);
}

#[test]
fn agent_write_powershell_bom_skips_ascii_bom_content_and_other_extensions() {
    let dir = tempfile::tempdir().unwrap();
    let ascii = "Write-Output 'ok'\n";
    assert_eq!(
        agent_write(&dir.path().join("a.ps1"), ascii).bytes,
        ascii.as_bytes()
    );
    let content = format!("\u{FEFF}{PS1_CJK}");
    assert_eq!(
        agent_write(&dir.path().join("b.ps1"), &content).bytes,
        content.as_bytes()
    );
    for name in ["x.py", "x.ps1.txt", "ps1", "x.ps", "x.bat"] {
        let got = agent_write(&dir.path().join(name), PS1_CJK);
        assert_eq!(got.bytes, PS1_CJK.as_bytes(), "{name}");
    }
}

#[test]
fn agent_write_gbk_powershell_script_stays_gbk_without_bom() {
    let (_dir, path) = write_existing("legacy.ps1", &gbk("# 旧注释\r\n$a = 1\r\n"));
    assert_eq!(
        agent_write(&path, "# 新注释\r\n$a = 2\r\n").bytes,
        gbk("# 新注释\r\n$a = 2\r\n")
    );
}

/// 大文件分支与普通分支共用 `encode_for_local_agent`；SSH 远端写入与编辑器保存走
/// `encode_as_detected`，不补 BOM。
#[test]
fn powershell_bom_only_on_local_agent_utf8_encoding() {
    let ps1 = Path::new("big.ps1");
    assert_eq!(
        encode_for_local_agent(ps1, PS1_CJK, TextEncoding::Utf8).unwrap(),
        with_bom(PS1_CJK.as_bytes())
    );
    assert_eq!(
        encode_for_local_agent(ps1, PS1_CJK, TextEncoding::Gbk).unwrap(),
        gbk(PS1_CJK)
    );
    for detected in [Some(TextEncoding::Utf8), None] {
        assert_eq!(
            encode_as_detected(detected, PS1_CJK).unwrap(),
            PS1_CJK.as_bytes()
        );
    }
}

/// 带 BOM 的 UTF-16LE：开头 `FF` 不是合法 UTF-8，又含 NUL，判为二进制，换行不动。
#[test]
fn agent_write_utf16_file_is_not_treated_as_text() {
    let sample = utf16le("a\r\nb\r\n");
    assert!(std::str::from_utf8(&sample).is_err());
    let (_dir, path) = write_existing("u16.txt", &sample);
    assert_eq!(agent_write(&path, "a\nb\n").bytes, b"a\nb\n");
}

/// 无 BOM 的纯 ASCII UTF-16LE 是合法 UTF-8（含 NUL 也算），被当作 UTF-8；CR 与 LF 之间
/// 隔着 NUL，换行统计成 LF，所以 LF 新内容不变。
#[test]
fn agent_write_ascii_utf16le_without_bom_counts_as_lf_utf8() {
    let sample: Vec<u8> = "a\r\nb\r\n"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    assert!(std::str::from_utf8(&sample).is_ok());
    let (_dir, path) = write_existing("u16-ascii.txt", &sample);
    assert_eq!(agent_write(&path, "a\nb\n").bytes, b"a\nb\n");
}

/// 带 BOM、含中文的 UTF-16LE 不是合法 UTF-8，又含 NUL，判为二进制：新内容原样写入。
#[test]
fn agent_write_utf16le_with_bom_and_cjk_is_binary() {
    let sample = utf16le("中文\r\n第二行\r\n");
    assert!(std::str::from_utf8(&sample).is_err());
    assert!(sample.contains(&0));
    let (_dir, path) = write_existing("u16-cjk.txt", &sample);
    let content = "新\n内容\n";
    assert_eq!(agent_write(&path, content).bytes, content.as_bytes());
}

/// 二进制样本：不合法 UTF-8 且含 NUL（合法 UTF-8 即使含 NUL 也会被判成文本）。
/// 运行时构造：常量字面量会让 `invalid_from_utf8` lint 在编译期把下面的断言判为恒假报错。
fn binary_sample() -> Vec<u8> {
    b"\xFF\xFE\0\x01\r\n\0\r\n".to_vec()
}

#[test]
fn agent_write_binary_file_keeps_content() {
    let sample = binary_sample();
    assert!(std::str::from_utf8(&sample).is_err());
    let (_dir, path) = write_existing("blob.bin", &sample);
    assert_eq!(agent_write(&path, "a\nb\n").bytes, b"a\nb\n");
}

#[test]
fn large_file_detection_reports_line_endings_only_for_text() {
    let (_dir, path) = write_existing("big.txt", b"a\r\nb\r\n");
    let (detected, stats) = detect_large_file(&path);
    assert_eq!(detected, Some(TextEncoding::Utf8));
    assert_eq!(
        stats.and_then(|s| s.dominant()),
        Some(crate::security::line_ending::LineEnding::Crlf)
    );
    let sample = binary_sample();
    assert!(std::str::from_utf8(&sample).is_err());
    let (_dir, path) = write_existing("big.bin", &sample);
    assert_eq!(detect_large_file(&path), (None, None));
}
