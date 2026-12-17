//! 密钥变量分组的错误码（Q-84）。错误消息一律以 `CODE: ` 开头，
//! 前端命令层用 [`group_code`] 把它提成结构化错误码，网关原样把消息交给 sidecar。
//! 说明见 `docs/error-codes.md` §9.9。

/// 目标组已满：追加后超过上限 [`super::SECRET_ENV_GROUP_MAX`]，整批不写入。
pub const SECRET_ENV_GROUP_FULL: &str = "SECRET_ENV_GROUP_FULL";
/// 组不存在（`secret_group` 展开、改名、解散、移入时按名或 id 找不到）。
pub const SECRET_ENV_GROUP_NOT_FOUND: &str = "SECRET_ENV_GROUP_NOT_FOUND";
/// 组名为空、含控制字符或超过 [`super::SECRET_ENV_GROUP_NAME_MAX_CHARS`] 个字符。
pub const SECRET_ENV_GROUP_NAME_INVALID: &str = "SECRET_ENV_GROUP_NAME_INVALID";
/// 改名时新名字与本作用域另一个组重名（大小写不敏感）。
pub const SECRET_ENV_GROUP_NAME_TAKEN: &str = "SECRET_ENV_GROUP_NAME_TAKEN";

const ALL: &[&str] = &[
    SECRET_ENV_GROUP_FULL,
    SECRET_ENV_GROUP_NOT_FOUND,
    SECRET_ENV_GROUP_NAME_INVALID,
    SECRET_ENV_GROUP_NAME_TAKEN,
];

/// 消息以分组错误码开头（`CODE: ...`）时返回该码。
pub fn group_code(message: &str) -> Option<&'static str> {
    ALL.iter().copied().find(|code| {
        message
            .strip_prefix(code)
            .is_some_and(|rest| rest.starts_with(':'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_code_only_matches_a_leading_code() {
        assert_eq!(
            group_code("SECRET_ENV_GROUP_FULL: 组「OSS」已满"),
            Some(SECRET_ENV_GROUP_FULL)
        );
        assert_eq!(
            group_code("SECRET_ENV_GROUP_NAME_TAKEN: 重名"),
            Some(SECRET_ENV_GROUP_NAME_TAKEN)
        );
        assert_eq!(group_code("SECRET_ENV_GROUP_FULLY: x"), None);
        assert_eq!(group_code("SECRET_ENV_BATCH: 需要 1~6 个变量名"), None);
        assert_eq!(group_code("前缀 SECRET_ENV_GROUP_FULL: x"), None);
    }
}
