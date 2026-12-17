use super::*;

/// `preview` 必须在任何字节长度下都保持 UTF-8 字符边界，不能触发
/// 切片 panic——诊断路径的健壮性硬约束。Phase 2a 评审发现原实现只
/// 判定 `bytes[cut-1]` 是否为 continuation byte 再回退一步，当
/// `cut` 落在 3 字节字符的**第 3 字节**（尾 continuation）上时，
/// 回退一次后 `cut` 停在**第 2 字节**位置，尾字节变为 lead byte
/// 使循环误判可终止——`s[..cut]` 仍在字符中段 panic。本测试精确
/// 构造这一退化情形，`preview` 的 `is_char_boundary` 版本必须回退
/// 到字符起点而非第 2 字节位置。注意：`cut` 落在字符**起始字节**
/// 本身是合法边界（`is_char_boundary = true`），并非退化情形。
#[test]
fn preview_backs_off_when_cut_lands_mid_character() {
    // 构造 1 ASCII + 20 × "中" = 61 字节：`cut = min(61, 60) = 60`。
    // 第 N 个 "中" (1-indexed) 占字节 `[1 + (N-1)*3, 1 + N*3 - 1]`，
    // 第 20 个 "中" 占 [58, 59, 60] —— 字节 60 是该字符的**第 3
    // 字节** (continuation byte)，合法边界在字节 58 与字节 61。
    // `is_char_boundary(60) = false`，循环必须回退到字节 58。
    //
    // 这是 `is_char_boundary` 替代旧 continuation-byte-only 判定的
    // 最小可行证明：如果有人把回退条件误改回"只看尾字节是否
    // `10xx_xxxx`"，此测试**会崩在 `s[..cut]` 切片调用处**，而不
    // 是静默通过。
    let s: String = format!("a{}", "中".repeat(20));
    assert_eq!(s.len(), 61, "前置：构造字符串为 61 字节");
    assert!(
        !s.is_char_boundary(60),
        "前置：byte 60 必须是非法边界，否则本测试未覆盖修复路径"
    );

    let out = preview(&s);
    assert_eq!(out.len(), 58, "应回退到最近的合法边界字节 58");
    assert!(
        s.starts_with(&out),
        "preview 输出必须是原串的合法 UTF-8 前缀"
    );
    assert_eq!(
        out.chars().count(),
        20,
        "应保留 1 个 'a' + 19 个 '中' = 20 字符"
    );
}

#[test]
fn preview_accepts_ascii_shorter_than_limit() {
    assert_eq!(preview("hello"), "hello");
}

#[test]
fn preview_truncates_ascii_beyond_limit() {
    let s = "a".repeat(120);
    let out = preview(&s);
    assert_eq!(out.len(), 60);
    assert!(s.starts_with(&out));
}

/// `skip_inter_command_separators` 对"空白 + 逗号 + JSDoc"三类分
/// 隔符混合的真实生成物片段必须能干净跳到下一个 `async ` 起点，
/// 而不会被 JSDoc 文本里的 "async " 误导——这是 Phase 2a 修复的核
/// 心场景（`storage_directory_size` 的注释含"直接跑在 async 上下
/// 文"）。
#[test]
fn skip_separators_walks_through_comma_whitespace_and_jsdoc() {
    let src =
        "  ,  /** storageDirectorySize \n * 直接跑在 async 上下文\n */\nasync foo(x: number) :";
    let pos = skip_inter_command_separators(src, 0).expect("应成功跳过分隔符");
    assert!(
        src[pos..].starts_with("async "),
        "跳过分隔符后必须停在 async 关键字起点，实际 peek={:?}",
        &src[pos..pos.min(src.len()).min(pos + 20)]
    );
}

/// JSDoc 未闭合必须触发显式 `Err`，而不是静默吃掉剩余内容——否
/// 则下游 `extract_commands_interface` 会拿到截断的签名列表并通
/// 过数量校验（因为少一条正好等于 Legacy 的 20 - 1？概率低但门禁
/// 真正的意义是在 tauri-specta 模板变坏时立刻停止）。
#[test]
fn skip_separators_rejects_unterminated_jsdoc() {
    let src = "  /** no terminator ever comes";
    let err = skip_inter_command_separators(src, 0).expect_err("未闭合 JSDoc 必须报错");
    assert!(
        err.contains("no terminator"),
        "错误消息应带原文预览，便于排障；实际: {err}"
    );
}

/// `skip_inter_command_separators` 在起始即为非分隔符时必须**立
/// 即返回当前位置**，不推进也不报错——调用方 (`extract_commands_interface`)
/// 据此判定是否等于预期的 `async `。此测试挡住"把首个真实 token
/// 当分隔符吃掉"的误优化。
#[test]
fn skip_separators_stops_at_first_real_token() {
    let src = "async foo() :";
    let pos = skip_inter_command_separators(src, 0).expect("无分隔符应直接返回");
    assert_eq!(pos, 0);
}

/// 集合尾（`pos` 之后只剩分隔符）是合法退出路径——`extract_commands_interface`
/// 的主循环依赖 `abs >= inner.len()` 判定终止。此测试挡住"尾部
/// 有空白被当成非法内容"的误报。
#[test]
fn skip_separators_handles_trailing_whitespace_as_end_of_block() {
    let src = "   \n\n  ";
    let pos = skip_inter_command_separators(src, 0).expect("尾部纯空白应合法");
    assert_eq!(pos, src.len());
}
