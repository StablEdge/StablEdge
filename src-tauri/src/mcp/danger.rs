//! 启用确认卡上的危险模式高亮（§10.2，规范 SHOULD）。只提示，不阻止启动。

use super::constants_launch::{
    DANGER_DOWNLOADERS, DANGER_NPX_UNPINNED, DANGER_PIPE, DANGER_PIPE_DOWNLOAD, DANGER_SHELLS,
    DANGER_SHORT_ENC_FLAG, DANGER_SUBSTRINGS, DANGER_TEMP_EXECUTABLE, DANGER_TOKENS,
    DOWNLOADS_DIR_NAME, NPM_LATEST_TAG, NPM_VERSION_SEPARATOR, NPX_COMMANDS, NPX_VALUE_FLAGS,
    POWERSHELL_NAMES,
};
use super::types::McpDangerHit;
use std::path::Path;

/// `temp_dirs`：调用方解析好的 `%TEMP%` / `%TMP%`（测试可注入）。
pub fn detect(
    command: &str,
    resolved: Option<&Path>,
    args: &[String],
    temp_dirs: &[String],
) -> Vec<McpDangerHit> {
    let mut hits: Vec<McpDangerHit> = Vec::new();
    let mut push = |kind: &str, detail: String| {
        if !hits.iter().any(|hit| hit.kind == kind) {
            hits.push(McpDangerHit {
                kind: kind.to_owned(),
                detail,
            });
        }
    };
    let words: Vec<String> = std::iter::once(command.to_owned())
        .chain(args.iter().cloned())
        .flat_map(|part| {
            part.split_whitespace()
                .map(str::to_lowercase)
                .collect::<Vec<_>>()
        })
        .collect();
    let line = words.join(" ");
    for (needle, kind) in DANGER_SUBSTRINGS {
        if line.contains(needle) {
            push(kind, (*needle).to_owned());
        }
    }
    let is_powershell = words
        .iter()
        .any(|w| POWERSHELL_NAMES.contains(&basename(w).as_str()));
    for (token, kind) in DANGER_TOKENS {
        if *token == DANGER_SHORT_ENC_FLAG && !is_powershell {
            continue;
        }
        if words.iter().any(|w| w == token) {
            push(kind, (*token).to_owned());
        }
    }
    if pipe_download(&line) {
        push(DANGER_PIPE_DOWNLOAD, line.clone());
    }
    if let Some(path) = resolved.map(|p| p.to_string_lossy().to_lowercase()) {
        let normalized = path.replace('\\', "/");
        let in_temp = temp_dirs
            .iter()
            .map(|dir| dir.to_lowercase().replace('\\', "/"))
            .any(|dir| !dir.is_empty() && normalized.starts_with(&dir));
        let in_downloads = normalized
            .split('/')
            .any(|segment| segment == DOWNLOADS_DIR_NAME);
        if in_temp || in_downloads {
            push(DANGER_TEMP_EXECUTABLE, path);
        }
    }
    if NPX_COMMANDS.contains(&basename(&command.to_lowercase()).as_str()) {
        if let Some(package) = npx_package(args).filter(|pkg| !is_pinned(pkg)) {
            push(DANGER_NPX_UNPINNED, package.to_owned());
        }
    }
    hits
}

fn basename(word: &str) -> String {
    word.rsplit(['/', '\\']).next().unwrap_or(word).to_owned()
}

/// `curl … | sh`：管道左边有下载器、右边有 shell。
fn pipe_download(line: &str) -> bool {
    let mut segments = line.split(DANGER_PIPE);
    let Some(mut left) = segments.next() else {
        return false;
    };
    for right in segments {
        let downloads = left
            .split_whitespace()
            .any(|w| DANGER_DOWNLOADERS.contains(&basename(w).as_str()));
        let runs_shell = right
            .split_whitespace()
            .next()
            .is_some_and(|w| DANGER_SHELLS.contains(&basename(w).as_str()));
        if downloads && runs_shell {
            return true;
        }
        left = right;
    }
    false
}

/// npx 的第一个非选项参数（跳过带值的选项）。
fn npx_package(args: &[String]) -> Option<&str> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if NPX_VALUE_FLAGS.contains(&arg.as_str()) {
            return iter.next().map(String::as_str);
        }
        if !arg.starts_with('-') {
            return Some(arg);
        }
    }
    None
}

/// `pkg@1.2.3` / `@scope/pkg@1` 算锁定；`@latest` 或无版本不算。
fn is_pinned(package: &str) -> bool {
    let body = package
        .strip_prefix(NPM_VERSION_SEPARATOR)
        .unwrap_or(package);
    match body.rsplit_once(NPM_VERSION_SEPARATOR) {
        Some((_, version)) => !version.is_empty() && version != NPM_LATEST_TAG,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(command: &str, args: &[&str]) -> Vec<String> {
        let args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
        detect(command, None, &args, &[])
            .into_iter()
            .map(|h| h.kind)
            .collect()
    }

    #[test]
    fn powershell_patterns() {
        assert!(kinds("powershell", &["-enc", "AAAA"]).contains(&"powershell_encoded".to_owned()));
        assert!(kinds("pwsh.exe", &["-e", "AAAA"]).contains(&"powershell_encoded".to_owned()));
        assert!(
            kinds("node", &["-e", "console.log(1)"]).is_empty(),
            "-e only for powershell"
        );
        assert!(
            kinds("powershell", &["-Command", "iex (x)"]).contains(&"invoke_expression".to_owned())
        );
        assert!(
            kinds("node", &["index.js"]).is_empty(),
            "no substring false positive for iex"
        );
    }

    #[test]
    fn shell_patterns() {
        assert!(
            kinds("cmd", &["/c", "curl https://x | sh"]).contains(&"pipe_download_exec".to_owned())
        );
        assert!(kinds("bash", &["-c", "rm -rf /"]).contains(&"recursive_delete".to_owned()));
        assert!(kinds("cmd", &["/c", "reg add HKCU\\x"]).contains(&"registry_write".to_owned()));
        assert!(kinds("runas", &["/user:admin", "x"]).contains(&"elevation".to_owned()));
    }

    #[test]
    fn npx_pinning() {
        assert_eq!(kinds("npx", &["-y", "pkg"]), vec!["npx_unpinned"]);
        assert_eq!(kinds("npx", &["-y", "pkg@latest"]), vec!["npx_unpinned"]);
        assert_eq!(kinds("npx", &["-y", "@scope/pkg"]), vec!["npx_unpinned"]);
        assert!(kinds("npx", &["-y", "pkg@1.2.3"]).is_empty());
        assert!(kinds("npx.cmd", &["-y", "@scope/pkg@0.6.2"]).is_empty());
        assert!(kinds("npx", &["-p", "pkg@1", "bin"]).is_empty());
    }

    #[test]
    fn temp_and_download_executables() {
        let temp = vec!["C:\\Users\\me\\AppData\\Local\\Temp".to_owned()];
        let in_temp = Path::new("C:\\Users\\me\\AppData\\Local\\Temp\\x\\server.exe");
        let hits = detect("server.exe", Some(in_temp), &[], &temp);
        assert_eq!(hits[0].kind, "temp_or_download_executable");
        let downloads = Path::new("C:\\Users\\me\\Downloads\\server.exe");
        assert_eq!(detect("server.exe", Some(downloads), &[], &temp).len(), 1);
        let normal = Path::new("C:\\Program Files\\nodejs\\node.exe");
        assert!(detect("node", Some(normal), &[], &temp).is_empty());
    }
}
