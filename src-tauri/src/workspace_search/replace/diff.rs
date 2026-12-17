//! 替换预览 diff：逐行对比原文/替换后文本，产出 `-`/`+` 前缀行，供前端
//! 展示"将要发生什么"。不是完整 LCS diff（那对预览场景过重），只做
//! 定位到第一处差异、从该处起成对展示的简化实现，行数受上限保护。

pub fn build_diff_lines(original: &str, updated: &str, max_lines: usize) -> Vec<String> {
    if original == updated {
        return Vec::new();
    }
    let old_lines: Vec<&str> = original.lines().collect();
    let new_lines: Vec<&str> = updated.lines().collect();

    let common_prefix = old_lines
        .iter()
        .zip(new_lines.iter())
        .take_while(|(a, b)| a == b)
        .count();

    let old_suffix_start = old_lines.len()
        - old_lines[common_prefix..]
            .iter()
            .rev()
            .zip(new_lines[common_prefix..].iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
    let new_suffix_start = new_lines.len()
        - old_lines[common_prefix..]
            .iter()
            .rev()
            .zip(new_lines[common_prefix..].iter().rev())
            .take_while(|(a, b)| a == b)
            .count();

    let mut out = Vec::new();
    for line in &old_lines[common_prefix..old_suffix_start] {
        if out.len() >= max_lines {
            break;
        }
        out.push(format!("- {line}"));
    }
    for line in &new_lines[common_prefix..new_suffix_start] {
        if out.len() >= max_lines {
            break;
        }
        out.push(format!("+ {line}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_text_yields_no_diff_lines() {
        assert!(build_diff_lines("same\ntext", "same\ntext", 10).is_empty());
    }

    #[test]
    fn single_line_change_produces_minus_plus_pair() {
        let out = build_diff_lines("a\nb\nc", "a\nX\nc", 10);
        assert_eq!(out, vec!["- b".to_string(), "+ X".to_string()]);
    }

    #[test]
    fn diff_output_is_capped_at_max_lines() {
        let old = (0..20)
            .map(|i| format!("l{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let new = (0..20)
            .map(|i| format!("m{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let out = build_diff_lines(&old, &new, 5);
        assert_eq!(out.len(), 5);
    }

    #[test]
    fn append_only_change_shows_only_plus_lines() {
        let out = build_diff_lines("a\nb", "a\nb\nc", 10);
        assert_eq!(out, vec!["+ c".to_string()]);
    }
}
