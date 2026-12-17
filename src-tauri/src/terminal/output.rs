//! 终端输出字节的纯函数处理：日志脱敏（去 ANSI / 控制序列）与尾部截断。
//!
//! PTY / SSH channel 输出必须以原始字节进入内存缓冲，供 xterm.js 解析
//! ANSI；但工作区 cache log 是给人读的 `.txt`，写盘前经 [`strip_ansi_for_log`]
//! 过滤。本文件不持有任何 session 状态，两个后端共用。

use super::cmd_tracking;
use crate::process::output::decode_console_bytes;

const ESC: u8 = 0x1b;
const CSI_INTRODUCER: u8 = b'[';
/// CSI 结尾字节：CUP / HVP 把光标定位到「行;列」，CNL 下移 n 行并回到行首。
const CSI_CUP_FINAL: u8 = b'H';
const CSI_HVP_FINAL: u8 = b'f';
const CSI_CNL_FINAL: u8 = b'E';
const CSI_PARAM_SEPARATOR: u8 = b';';
/// 行首列号；CUP / HVP 省略列参数时也是它。
const LINE_START_COLUMN: u32 = 1;

/// 过滤写盘内容中的终端控制序列；不改变内存缓冲的原始字节语义。
pub(super) fn strip_ansi_for_log(bytes: &[u8]) -> Vec<u8> {
    strip_controls(bytes, false)
}

/// 给 agent 的文本用：在 [`strip_ansi_for_log`] 的基础上，光标跳到某行行首（CUP / HVP 列为 1 或省略、
/// CNL）且前面不在行首时补一个 `\n`。ConPTY 在一行正好写满（延迟换行）后换行用的是 CUP 而不是
/// `\r\n`，不补的话下一行会粘到上一行末尾，按行首判定的失败标记就认不出来。其它光标移动照旧不补。
fn strip_ansi_for_agent(bytes: &[u8]) -> Vec<u8> {
    strip_controls(bytes, true)
}

fn strip_controls(bytes: &[u8], break_on_line_start_jump: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            ESC => {
                let end = skip_escape_sequence(bytes, i);
                if break_on_line_start_jump
                    && jumps_to_line_start(&bytes[i..end])
                    && out.last().is_some_and(|&last| last != b'\n')
                {
                    out.push(b'\n');
                }
                i = end;
            }
            b'\n' | b'\r' | b'\t' => {
                out.push(bytes[i]);
                i += 1;
            }
            // 丢弃其它 C0 控制字符（BEL/BS/NUL 等），避免日志继续出现不可见控制码。
            b if b < 0x20 => {
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    out
}

fn skip_escape_sequence(bytes: &[u8], esc: usize) -> usize {
    let Some(&kind) = bytes.get(esc + 1) else {
        return esc + 1;
    };
    match kind {
        CSI_INTRODUCER => skip_until_final_byte(bytes, esc + 2),
        b']' | b'P' | b'^' | b'_' | b'X' => skip_string_escape(bytes, esc + 2),
        _ => (esc + 2).min(bytes.len()),
    }
}

fn skip_until_final_byte(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if (0x40..=0x7e).contains(&bytes[i]) {
            return i + 1;
        }
        i += 1;
    }
    bytes.len()
}

/// 一段完整的转义序列是不是「光标跳到某行行首」：CNL，或列参数为 1 / 省略的 CUP / HVP。
/// 带私有前缀、中间字节或多余参数的都不算；没收尾的半段序列结尾不是 H / f / E，也不算。
fn jumps_to_line_start(seq: &[u8]) -> bool {
    let Some(body) = seq.strip_prefix(&[ESC, CSI_INTRODUCER]) else {
        return false;
    };
    let Some((&final_byte, params)) = body.split_last() else {
        return false;
    };
    let numeric = params
        .iter()
        .all(|&b| b.is_ascii_digit() || b == CSI_PARAM_SEPARATOR);
    match final_byte {
        CSI_CNL_FINAL => params.iter().all(u8::is_ascii_digit),
        CSI_CUP_FINAL | CSI_HVP_FINAL if numeric => {
            let mut fields = params.split(|&b| b == CSI_PARAM_SEPARATOR).skip(1);
            let column = fields.next().unwrap_or_default();
            fields.next().is_none()
                && (column.is_empty()
                    || std::str::from_utf8(column)
                        .ok()
                        .and_then(|value| value.parse::<u32>().ok())
                        == Some(LINE_START_COLUMN))
        }
        _ => false,
    }
}

fn skip_string_escape(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if bytes[i] == 0x07 {
            return i + 1;
        }
        if bytes[i] == ESC && bytes.get(i + 1) == Some(&b'\\') {
            return i + 2;
        }
        i += 1;
    }
    bytes.len()
}

/// 给 agent 读的终端文本：去掉 ANSI / OSC（含 shell 集成标记），光标跳到下一行行首按换行处理
/// （见 [`strip_ansi_for_agent`]），回车覆盖的行（进度条等）只留最后一次重绘。光标定位式的整屏
/// 重绘无法还原，仍可能出现重复行。
pub(super) fn terminal_text_for_agent(bytes: &[u8]) -> String {
    let plain = cmd_tracking::strip_tokens(&decode_console_bytes(&strip_ansi_for_agent(bytes)));
    plain
        .split('\n')
        .map(last_carriage_return_segment)
        .collect::<Vec<_>>()
        .join("\n")
}

fn last_carriage_return_segment(line: &str) -> &str {
    let line = line.strip_suffix('\r').unwrap_or(line);
    line.rsplit('\r').next().unwrap_or(line)
}

/// 从输出中剔除 shell 对这些命令行的回显（每条至多一次），避免 pattern 命中命令文本本身。
pub(super) fn without_echoed_inputs<'a>(
    text: &str,
    inputs: impl IntoIterator<Item = &'a String>,
) -> String {
    let mut remaining = text.to_string();
    for input in inputs {
        if let Some(at) = remaining.find(input.as_str()) {
            remaining.replace_range(at..at + input.len(), "");
        }
    }
    remaining
}

/// 取缓冲尾部至多 `max` 字节；第二个返回值表示是否发生截断。
pub(super) fn tail_bytes(buf: &[u8], max: usize) -> (&[u8], bool) {
    if buf.len() > max {
        (&buf[buf.len() - max..], true)
    } else {
        (buf, false)
    }
}

/// 按字符数截断（展示用命令预览）。
pub(super) fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    s.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::outcome::wait_failure::failure_line;

    #[test]
    fn strips_csi_sequences_from_terminal_log() {
        let raw = b"hello\x1b[K\r\n\x1b[1;64Hworld\x1b[?25h";
        let plain = String::from_utf8(strip_ansi_for_log(raw)).unwrap();
        assert_eq!(plain, "hello\r\nworld");
    }

    #[test]
    fn strips_osc_and_c0_control_bytes_but_keeps_text() {
        let raw = "标题\x1b]0;window title\x07\nok\x08!".as_bytes();
        let plain = String::from_utf8(strip_ansi_for_log(raw)).unwrap();
        assert_eq!(plain, "标题\nok!");
    }

    #[test]
    fn agent_text_drops_integration_markers_and_carriage_return_redraws() {
        let raw = "\x1b]633;E;stabledge;V3JpdGU=\x07\x1b]633;D;stabledge;0\x07PS D:\\> \x1b[93mls\x1b[m\r\n 10%\r 55%\r100%\r\nDONE\r\n";
        assert_eq!(
            terminal_text_for_agent(raw.as_bytes()),
            "PS D:\\> ls\n100%\nDONE\n"
        );
    }

    #[test]
    fn echoed_command_is_removed_once_before_matching() {
        let inputs = vec!["1..3 | % { $_ }; Write-Output 'DONE'".to_string()];
        let echo_only = "PS> 1..3 | % { $_ }; Write-Output 'DONE'\n1\n2\n";
        assert!(!without_echoed_inputs(echo_only, &inputs).contains("DONE"));
        let finished = format!("{echo_only}3\nDONE\n");
        assert!(without_echoed_inputs(&finished, &inputs).contains("DONE"));
    }

    /// 提示符 + 回显正好写满一行时，ConPTY 换到下一行用的是 CUP（`ESC[<row>;1H`），不是 `\r\n`。
    const FULL_ROW_ECHO: &[u8] = b"C:\\w>set M=Build FAILED.& x\x1b[3;1HBuild FAILED.\r\n";

    #[test]
    fn agent_text_breaks_line_when_cursor_jumps_to_line_start() {
        let text = terminal_text_for_agent(FULL_ROW_ECHO);
        assert!(text.lines().any(|line| line == "Build FAILED."), "{text:?}");
        for jump in [
            "\x1b[3;1H",
            "\x1b[3H",
            "\x1b[H",
            "\x1b[;1H",
            "\x1b[3;1f",
            "\x1b[E",
            "\x1b[2E",
        ] {
            let raw = format!("ab{jump}cd");
            assert_eq!(
                terminal_text_for_agent(raw.as_bytes()),
                "ab\ncd",
                "{jump:?}"
            );
        }
    }

    #[test]
    fn agent_text_does_not_add_a_break_when_already_at_line_start() {
        assert_eq!(terminal_text_for_agent(b"ab\r\n\x1b[3;1Hcd"), "ab\ncd");
        assert_eq!(terminal_text_for_agent(b"\x1b[H\x1b[2Jcd"), "cd");
    }

    #[test]
    fn agent_text_keeps_other_cursor_moves_inline() {
        for seq in [
            "\x1b[3;5H",
            "\x1b[2C",
            "\x1b[A",
            "\x1b[2B",
            "\x1b[D",
            "\x1b[3;1;2H",
            "\x1b[?25h",
            "\x1b[K",
            "\x1b]0;t\x07",
        ] {
            let raw = format!("ab{seq}cd");
            assert_eq!(terminal_text_for_agent(raw.as_bytes()), "abcd", "{seq:?}");
        }
    }

    #[test]
    fn log_strip_does_not_break_lines_on_cursor_jumps() {
        assert_eq!(
            strip_ansi_for_log(FULL_ROW_ECHO),
            b"C:\\w>set M=Build FAILED.& xBuild FAILED.\r\n"
        );
    }

    #[test]
    fn full_row_cmd_echo_still_wakes_on_failure_after_echo_removal() {
        let command = "set M=Build FAILED.& call echo %M%& ping -n 60 127.0.0.1 >nul";
        // 43 列提示符 + 77 列回显（两个记号加命令）= 120 列，正好是会话默认列宽。
        let raw = format!(
            "\x1b]633;A;stabledge\x1b\\C:\\Users\\bob\\AppData\\Local\\Temp\\.tmpAbCdEf>{}{command}{}\x1b[5;1HBuild FAILED.\r\n",
            cmd_tracking::BEGIN_TOKEN,
            cmd_tracking::DONE_TOKEN,
        );
        let echoes = vec![command.to_string()];
        let text = without_echoed_inputs(&terminal_text_for_agent(raw.as_bytes()), &echoes);
        assert_eq!(
            failure_line(&text).as_deref(),
            Some("Build FAILED."),
            "{text:?}"
        );
    }

    #[test]
    fn tail_bytes_reports_truncation() {
        let buf = b"0123456789";
        let (tail, dropped) = tail_bytes(buf, 4);
        assert_eq!(tail, b"6789");
        assert!(dropped);
        let (all, kept) = tail_bytes(buf, 100);
        assert_eq!(all, buf);
        assert!(!kept);
    }
}
