//! `/secure/search` 的 ripgrep 参数构造。
//!
//! glob 优先级（rg 13/14，内置 14.1.1 实测）：rg 先装入全部 `--glob`，再装入全部 `--iglob`，
//! 同一个路径命中多条时**后装入的优先**；与它们在命令行里的相对位置无关，只有同类之间按出现
//! 顺序。因此：
//! - 点名的排除项用 `--iglob '!<name>/'`（大小写不敏感；末尾 `/` 只排目录，同名文件照常搜），
//!   写在用户 glob 之前。它们总会压过用户的 `--glob`，所以用户 glob 点名的目录由
//!   [`super::excludes`] 事先从名单里拿掉，用户 glob 的意图不被覆盖。
//! - 私有项用 `--iglob '!<name>'`（文件和目录都排：项目标记 `.sd` 是文件），放在最后，
//!   谁都压不过它；起点已经指进去时（terminal 日志子树）由 [`super::excludes`] 拿掉。

use super::constants::{FLAG_IGLOB, GLOB_DIR_SUFFIX, GLOB_NEGATE, MAX_COLUMNS, MAX_FILESIZE};
use super::excludes::Excludes;
use super::{bound_context, SearchRequest};

const FLAG_LINE_NUMBER: &str = "--line-number";
const FLAG_WITH_FILENAME: &str = "--with-filename";
const FLAG_COLOR: &str = "--color";
const FLAG_COLOR_NEVER: &str = "never";
const FLAG_CONTEXT: &str = "--context";
const FLAG_FIXED_STRINGS: &str = "--fixed-strings";
const FLAG_IGNORE_CASE: &str = "--ignore-case";
const FLAG_GLOB: &str = "--glob";
const FLAG_FILES: &str = "--files";
/// 显式标出检索式：否则 `-error`、`--hidden` 这类以 `-` 开头的 query 会被 rg 当成参数。
const FLAG_REGEXP: &str = "--regexp";
/// 始终不看忽略规则、也搜点文件：Agent 要找的常是 `.gitignore` 命中的产物、`.env.example`、
/// `.github/` 这类文件，rg 默认跳过它们又不提示，Agent 会误判文件不存在。体量大的目录与
/// 私有目录改由固定排除名单兜住（见 [`super::excludes`]）。不加 `--follow`。
const FLAGS_SEARCH_ALL: [&str; 2] = ["--no-ignore", "--hidden"];
const FLAG_MAX_COLUMNS: &str = "--max-columns";
const FLAG_MAX_COLUMNS_PREVIEW: &str = "--max-columns-preview";
const FLAG_MAX_FILESIZE: &str = "--max-filesize";

/// `excludes` 是本次实际排除的名单（已去掉起点路径与用户 glob 指进去的项）。
pub(super) fn build_content_args(
    req: &SearchRequest,
    path: &str,
    excludes: &Excludes,
) -> Vec<String> {
    let mut args = vec![
        FLAG_LINE_NUMBER.to_string(),
        FLAG_WITH_FILENAME.to_string(),
        FLAG_COLOR.to_string(),
        FLAG_COLOR_NEVER.to_string(),
        FLAG_CONTEXT.to_string(),
        bound_context(req.context).to_string(),
        FLAG_MAX_COLUMNS.to_string(),
        MAX_COLUMNS.to_string(),
        FLAG_MAX_COLUMNS_PREVIEW.to_string(),
        FLAG_MAX_FILESIZE.to_string(),
        MAX_FILESIZE.to_string(),
    ];
    if !req.regex.unwrap_or(false) {
        args.push(FLAG_FIXED_STRINGS.to_string());
    }
    if !req.case_sensitive.unwrap_or(false) {
        args.push(FLAG_IGNORE_CASE.to_string());
    }
    push_common(&mut args, req, excludes);
    args.extend([FLAG_REGEXP.to_string(), req.query.clone(), path.to_string()]);
    args
}

/// files 模式不加 `--max-filesize`：按文件名找大文件（日志、数据集）时不该凭大小把它藏起来。
pub(super) fn build_files_args(
    req: &SearchRequest,
    path: &str,
    excludes: &Excludes,
) -> Vec<String> {
    let mut args = vec![FLAG_FILES.to_string()];
    push_common(&mut args, req, excludes);
    args.push(path.to_string());
    args
}

/// 顺序：搜索范围开关 → 点名排除 → 用户 glob → 私有排除（优先级说明见模块注释）。
fn push_common(args: &mut Vec<String>, req: &SearchRequest, excludes: &Excludes) {
    args.extend(FLAGS_SEARCH_ALL.iter().map(ToString::to_string));
    for name in &excludes.named {
        args.extend([
            FLAG_IGLOB.to_string(),
            format!("{GLOB_NEGATE}{name}{GLOB_DIR_SUFFIX}"),
        ]);
    }
    if let Some(glob) = req.glob.as_deref().filter(|g| !g.trim().is_empty()) {
        args.extend([FLAG_GLOB.to_string(), glob.to_string()]);
    }
    for name in &excludes.private {
        args.extend([FLAG_IGLOB.to_string(), format!("{GLOB_NEGATE}{name}")]);
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::req;
    use super::*;

    use super::super::constants::PRIVATE_EXCLUDED_NAMES;
    use crate::terminal::constants::LOG_DIR_COMPONENTS;
    use std::path::{Path, PathBuf};

    fn plain() -> Excludes {
        Excludes::for_local(Path::new("ws"), None)
    }

    /// `flag value` 这一对在参数里的位置。
    fn pair_at(args: &[String], flag: &str, value: &str) -> Option<usize> {
        args.windows(2).position(|w| w[0] == flag && w[1] == value)
    }

    #[test]
    fn content_args_use_fixed_strings_by_default() {
        let args = build_content_args(&req("needle"), "root", &plain());

        assert!(args.contains(&FLAG_FIXED_STRINGS.to_string()));
        assert!(args.contains(&FLAG_IGNORE_CASE.to_string()));
        assert!(args.ends_with(&[
            FLAG_REGEXP.to_string(),
            "needle".to_string(),
            "root".to_string()
        ]));
    }

    /// 以 `-` 开头的检索式必须紧跟在 `--regexp` 后，不能被 rg 解析成参数；
    /// 与真开关 `--hidden` 同名时也只多出这一处。
    #[test]
    fn dash_leading_query_is_passed_as_pattern() {
        let args = build_content_args(&req("--hidden"), "root", &plain());
        let at = args.iter().rposition(|a| a == "--hidden").unwrap();

        assert_eq!(args[at - 1], FLAG_REGEXP);
        assert_eq!(args.iter().filter(|a| *a == "--hidden").count(), 2);
    }

    /// 改后普通搜索也带 `--no-ignore --hidden`（原先只有 terminal 日志子树带）。
    #[test]
    fn ignore_rules_are_bypassed_only_when_requested() {
        let request = req("needle");
        let content = build_content_args(&request, "root", &plain());
        let files = build_files_args(&request, "root", &plain());

        for args in [&content, &files] {
            assert!(FLAGS_SEARCH_ALL
                .iter()
                .all(|flag| args.contains(&flag.to_string())));
            assert!(!args.iter().any(|a| a == "--follow"));
        }
        assert!(pair_at(&content, FLAG_MAX_COLUMNS, &MAX_COLUMNS.to_string()).is_some());
        assert!(content.contains(&FLAG_MAX_COLUMNS_PREVIEW.to_string()));
        assert!(pair_at(&content, FLAG_MAX_FILESIZE, MAX_FILESIZE).is_some());
        assert!(!files.contains(&FLAG_MAX_FILESIZE.to_string()));
    }

    #[test]
    fn every_exclude_is_emitted() {
        let ex = plain();
        let args = build_files_args(&req("x"), "root", &ex);
        for name in &ex.named {
            assert!(
                pair_at(&args, FLAG_IGLOB, &format!("!{name}/")).is_some(),
                "{name}"
            );
        }
        for name in PRIVATE_EXCLUDED_NAMES {
            assert!(
                pair_at(&args, FLAG_IGLOB, &format!("!{name}")).is_some(),
                "{name}"
            );
        }
    }

    /// `target` 与 `target-*` 只排这两种目录：不写成 `target*`，`targets/` 照常搜。
    #[test]
    fn target_globs_are_dir_only_and_do_not_cover_targets() {
        let args = build_files_args(&req("x"), "root", &plain());
        assert!(pair_at(&args, FLAG_IGLOB, "!target/").is_some());
        assert!(pair_at(&args, FLAG_IGLOB, "!target-*/").is_some());
        assert!(!args.iter().any(|a| a == "!target*/" || a == "!target*"));
    }

    #[test]
    fn start_inside_node_modules_does_not_exclude_it() {
        let start = PathBuf::from("ws").join("node_modules").join("pkg");
        let args = build_files_args(&req("x"), "root", &Excludes::for_local(&start, None));
        assert!(pair_at(&args, FLAG_IGLOB, "!node_modules/").is_none());
        assert!(pair_at(&args, FLAG_IGLOB, "!.git/").is_some());
    }

    /// terminal 日志子树起点：`.stabledge` 与 `.cache` 都不排除，其它私有名照排。
    #[test]
    fn terminal_log_start_keeps_its_own_segments() {
        let start = LOG_DIR_COMPONENTS
            .iter()
            .fold(PathBuf::from("ws"), |dir, seg| dir.join(seg));
        let args = build_content_args(&req("x"), "root", &Excludes::for_local(&start, None));
        assert!(pair_at(&args, FLAG_IGLOB, &format!("!{}", LOG_DIR_COMPONENTS[0])).is_none());
        assert!(pair_at(&args, FLAG_IGLOB, &format!("!{}/", LOG_DIR_COMPONENTS[1])).is_none());
        assert!(pair_at(&args, FLAG_IGLOB, "!.sd").is_some());
    }

    /// 点名排除在用户 glob 之前，私有排除在用户 glob 之后（同为 `--iglob` 时后者优先）。
    #[test]
    fn user_glob_sits_between_named_and_private_excludes() {
        let mut request = req("x");
        request.glob = Some("*.rs".to_string());
        let args = build_content_args(&request, "root", &plain());
        let user = pair_at(&args, FLAG_GLOB, "*.rs").unwrap();
        let last_named = args
            .iter()
            .rposition(|a| a.ends_with(GLOB_DIR_SUFFIX))
            .unwrap();
        let first_private = pair_at(
            &args,
            FLAG_IGLOB,
            &format!("!{}", PRIVATE_EXCLUDED_NAMES[0]),
        )
        .unwrap();
        assert!(last_named < user && user < first_private);
    }
}
