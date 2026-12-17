//! 从 shell 命令里认出 `git commit`（Q175-D5 / Q179 分歧二）。
//!
//! [`super::classify::classify_shell`] 只认推送 / 开 PR / 合并 / 外发，本地提交不越它的档；外部来源
//! 交给 Agent 后授权只做到本地（`local_edit`），提交也要拦。这里单独认 `git commit`，`classify_shell`
//! 不变。只在会话授权低于 [`Tier::Commit`] 时由 [`super::gate::guard_shell`] 拿去重校。
//!
//! 规则：一遍状态机扫整条命令，引号外的 `&&`、`||`、`;`、`|` 与换行切段（引号里的分隔符是普通字符，
//! 所以 `git commit -m "a; b"` 是一段），段内再按引号切词；只有引号到最后没闭合的那段认不出。段内第一个非环境变量赋值的词起，
//! 每个程序名是 git 的词（带路径或 `.exe` 也认）后面跳过全局选项（`-C <path>`、`-c k=v` 等），
//! 子命令恰好是 `commit` 才算。程序名认不出且带路径分隔符时，把后面相邻的词用空格拼回去再认
//! （未加引号的 `C:\Program Files\Git\bin\git.exe commit`）；宁可多拦。`git commit-tree`、`git log --grep commit`、`echo git commit`
//! （`echo` 后面的词不是程序名）、引号里的 commit 都不算。
//!
//! 不是安全边界：脚本、别名、`sh -c`、python / node 里的子进程认不出来，见报告的残留风险。

/// 段分隔符。
const SEGMENT_SEPARATORS: &[&str] = &["&&", "||", ";", "|", "\n", "\r"];
/// git 的程序名（去掉路径与 `.exe`、小写后比较）。
const GIT_PROGRAM: &str = "git";
const EXE_SUFFIX: &str = ".exe";
/// 后面带一个值的 git 全局选项。
const GIT_OPTIONS_WITH_VALUE: &[&str] = &["-C", "-c", "--git-dir", "--work-tree", "--namespace"];
/// 要认的子命令。
const VERB_COMMIT: &str = "commit";
/// 程序名前可以出现、本身不改变「后面是程序」的前缀命令。
const COMMAND_PREFIXES: &[&str] = &["sudo", "env", "command", "exec", "nohup", "time"];

/// 按引号外的分隔符切段，段内原样保留引号（交给 [`split_words`] 切词）。
fn split_segments(command: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut rest = command;
    while let Some(ch) = rest.chars().next() {
        if quote.is_none() {
            if let Some(sep) = SEGMENT_SEPARATORS.iter().find(|s| rest.starts_with(**s)) {
                segments.push(std::mem::take(&mut current));
                rest = &rest[sep.len()..];
                continue;
            }
        }
        match quote {
            Some(q) if ch == q => quote = None,
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            _ => {}
        }
        current.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    segments.push(current);
    segments
}

/// 按引号切词；引号不配对返回 `None`（这种段不认，交给 `classify_shell` 的可疑词兜底）。
fn split_words(segment: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut has_word = false;
    for ch in segment.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => {
                quote = Some(ch);
                has_word = true;
            }
            None if ch.is_whitespace() => {
                if has_word {
                    words.push(std::mem::take(&mut current));
                    has_word = false;
                }
            }
            None => {
                current.push(ch);
                has_word = true;
            }
        }
    }
    if quote.is_some() {
        return None;
    }
    if has_word {
        words.push(current);
    }
    Some(words)
}

fn program_name(word: &str) -> String {
    let base = word
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(word)
        .to_lowercase();
    match base.strip_suffix(EXE_SUFFIX) {
        Some(stem) => stem.to_owned(),
        None => base,
    }
}

fn is_env_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_')
    })
}

fn git_subcommand(args: &[String]) -> Option<&str> {
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if GIT_OPTIONS_WITH_VALUE.contains(&arg) {
            index += 2;
        } else if arg.starts_with('-') {
            index += 1;
        } else {
            return Some(arg);
        }
    }
    None
}

/// 路径分隔符：第一个词带它才尝试拼回未加引号的带空格路径。
const PATH_SEPARATORS: [char; 2] = ['/', '\\'];

/// 程序名认不出时，把 `words[0]` 与后面相邻的词逐个用空格拼回去：拼出的路径以 git / git.exe 结尾就返回
/// git 之后的参数。只在 `words[0]` 带路径分隔符时拼；接续的词以分隔符或 `-` 开头就停（那是新路径或选项）。
fn spaced_git_path(words: &[String]) -> Option<&[String]> {
    let first = words.first()?;
    if !first.contains(PATH_SEPARATORS) {
        return None;
    }
    let mut joined = first.clone();
    for (offset, word) in words.iter().enumerate().skip(1) {
        if word.starts_with(PATH_SEPARATORS) || word.starts_with('-') {
            return None;
        }
        joined.push(' ');
        joined.push_str(word);
        if program_name(&joined) == GIT_PROGRAM {
            return Some(&words[offset + 1..]);
        }
    }
    None
}

/// 段内的程序名：跳过环境变量赋值与 `sudo` 一类前缀，取第一个真正的程序。
fn segment_is_commit(words: &[String]) -> bool {
    let mut index = 0;
    while index < words.len() {
        let word = &words[index];
        if is_env_assignment(word) || COMMAND_PREFIXES.contains(&program_name(word).as_str()) {
            index += 1;
            continue;
        }
        let args = if program_name(word) == GIT_PROGRAM {
            &words[index + 1..]
        } else {
            match spaced_git_path(&words[index..]) {
                Some(args) => args,
                None => return false,
            }
        };
        return git_subcommand(args) == Some(VERB_COMMIT);
    }
    false
}

/// 命令里有没有 `git commit`。
pub fn is_git_commit(command: &str) -> bool {
    split_segments(command)
        .iter()
        .filter_map(|segment| split_words(segment))
        .any(|words| segment_is_commit(&words))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commit_forms_are_detected() {
        for command in [
            "git commit",
            "git commit -m x",
            "git commit -m 'fix: push later'",
            "git commit --amend --no-edit",
            "git commit -a -m wip",
            "git -C ../repo commit -m x",
            "git -c user.name=x commit -m y",
            "git --no-pager -C a -c k=v commit",
            "GIT_AUTHOR_NAME=x git commit -m y",
            "sudo git commit -m y",
            r"C:\Program Files\Git\bin\git.exe commit -m y",
            r#""C:\Program Files\Git\bin\git.exe" commit -m y"#,
            "/usr/bin/git commit",
            "GIT.EXE commit",
        ] {
            assert!(is_git_commit(command), "{command}");
        }
    }

    #[test]
    fn chained_commits_are_detected() {
        for command in [
            "git add . && git commit -m x",
            "cd a; git commit -m x",
            "false || git commit -m x",
            "echo y | git commit -F -",
            "git status\ngit commit -m x",
            "git commit -m \"fix: a; b\"",
            "git commit -m 'x | y'",
            "git commit -m \"a && b\"",
            "git add . && git commit -m \"a; b\"",
        ] {
            assert!(is_git_commit(command), "{command}");
        }
    }

    #[test]
    fn lookalikes_are_not_commits() {
        for command in [
            "git commit-tree HEAD^{tree}",
            "git log --grep commit",
            "git log --grep=commit",
            "echo git commit",
            "echo 'git commit -m x'",
            "printf \"git commit\"",
            "git status",
            "git show commit",
            "git -C commit status",
            "cargo fmt",
            "",
            "git commit -m \"unterminated",
            "echo \"x; git commit\"",
            r"C:\Program Files\Other\tool.exe commit",
        ] {
            assert!(!is_git_commit(command), "{command}");
        }
    }

    #[test]
    fn helpers_behave() {
        assert_eq!(program_name(r"C:\Git\bin\Git.exe"), GIT_PROGRAM);
        assert!(is_env_assignment("A_B=1"));
        assert!(!is_env_assignment("=1"));
        assert_eq!(split_segments("a && b; c").len(), 3);
        assert_eq!(split_words("'a b' c"), Some(vec!["a b".into(), "c".into()]));
        assert_eq!(split_words("'a"), None);
        let args: Vec<String> = ["-C", "x", "commit"].iter().map(|s| (*s).into()).collect();
        assert_eq!(git_subcommand(&args), Some(VERB_COMMIT));
        assert!(!segment_is_commit(&[]));
    }

    #[test]
    fn spaced_git_path_rejoins_unquoted_paths() {
        let words = |s: &str| split_words(s).unwrap();
        let spaced = words(r"C:\Program Files\Git\bin\git.exe commit -m y");
        assert_eq!(
            spaced_git_path(&spaced).map(<[String]>::to_vec),
            Some(vec!["commit".into(), "-m".into(), "y".into()])
        );
        for other in [
            r"C:\Program Files\Other\tool.exe commit",
            "echo git commit",
            "./run.sh /usr/bin/git commit",
            "./run.sh -x git commit",
        ] {
            assert_eq!(spaced_git_path(&words(other)), None, "{other}");
        }
        assert_eq!(spaced_git_path(&[]), None);
    }

    #[test]
    fn separators_inside_quotes_do_not_split() {
        assert_eq!(split_segments("git commit -m \"a; b\"").len(), 1);
        assert_eq!(split_segments("echo 'x | y' && ls").len(), 2);
        assert_eq!(split_segments("a||b\nc").len(), 3);
        assert_eq!(
            split_segments("提交; git"),
            vec!["提交".to_owned(), " git".into()]
        );
    }
}
