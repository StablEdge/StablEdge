//! 终端类登录命令的整行显示（[`super::RunYourself::command_line`]）：只给人看，不拿去执行。
//! 从 `service.rs` 拆出（loc 上限），行为不变。

/// 整行命令（只给人看）：Windows 按 `CommandLineToArgvW` 的规则加引号，其他平台按 POSIX shell。
pub fn command_line(program: &str, args: &[String], windows: bool) -> String {
    let words = std::iter::once(program).chain(args.iter().map(String::as_str));
    if windows {
        words.map(quote_windows).collect::<Vec<_>>().join(" ")
    } else {
        shell_words::join(words)
    }
}

/// 一个参数按 `CommandLineToArgvW` 的规则加引号：含空白、引号或 cmd 元字符时整体加引号，
/// 引号前的反斜杠加倍再转义引号，结尾的反斜杠加倍。
fn quote_windows(word: &str) -> String {
    const SPECIAL: [char; 9] = [' ', '\t', '"', '&', '|', '<', '>', '^', '%'];
    if !word.is_empty() && !word.contains(SPECIAL) {
        return word.to_owned();
    }
    let mut quoted = String::from('"');
    let mut backslashes = 0;
    for ch in word.chars() {
        if ch == '\\' {
            backslashes += 1;
            continue;
        }
        let escapes = if ch == '"' {
            backslashes * 2 + 1
        } else {
            backslashes
        };
        quoted.push_str(&"\\".repeat(escapes));
        quoted.push(ch);
        backslashes = 0;
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| (*word).to_owned()).collect()
    }

    #[test]
    fn windows_command_lines_follow_the_argv_quoting_rules() {
        let program = r"C:\Program Files\nodejs\glab.cmd";
        let line = command_line(program, &args(&["auth", "login", ""]), true);
        assert_eq!(line, r#""C:\Program Files\nodejs\glab.cmd" auth login """#);
        let line = command_line("gh", &args(&[r#"say "hi""#, r"dir\ x\"]), true);
        assert_eq!(line, r#"gh "say \"hi\"" "dir\ x\\""#);
        let line = command_line(r"C:\bin\gh.exe", &args(&["a&b"]), true);
        assert_eq!(line, r#"C:\bin\gh.exe "a&b""#);
    }

    #[test]
    fn posix_command_lines_use_shell_quoting() {
        let line = command_line("/opt/my tools/glab", &args(&["auth", "it's"]), false);
        assert_eq!(line, r#"'/opt/my tools/glab' auth 'it'\''s'"#);
    }
}
