//! 主题 token 白名单的条目形状。条目本身由 `scripts/user-theme-codegen.mjs` 从
//! `protocol/theme/user-theme-tokens.json` 生成到 `generated_tokens.rs`；本文件的接口固定，
//! codegen 产物直接引用，改字段要同步改生成脚本。

use serde::Serialize;

/// token 的取值类型（方案 3.4）。序列化只给 Skill 网关 `/secure/theme/current` 用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TokenKind {
    Color,
    Length,
    Number,
    Percent,
    Shadow,
}

/// 一条白名单 token：名字、分组、类型、取值范围、是否能进登录页。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserThemeTokenSpec {
    pub name: &'static str,
    pub group: &'static str,
    pub kind: TokenKind,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub login: bool,
}

/// 按名字查白名单条目。
pub fn find_token(name: &str) -> Option<&'static UserThemeTokenSpec> {
    super::generated_tokens::USER_THEME_TOKENS
        .iter()
        .find(|spec| spec.name == name)
}
