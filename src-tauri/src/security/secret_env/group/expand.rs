//! `shell_execute` 的 `secret_group`：在宿主侧把组名展开成成员变量名（Q-84）。
//!
//! 组名大小写不敏感；成员按加入顺序追加到 `secret_env` 后面，已有的不重复；
//! 任一组不存在整条拒绝（[`codes::SECRET_ENV_GROUP_NOT_FOUND`]），展开后超过
//! [`MAX_INJECT`] 个以 `SECRET_ENV_BATCH` 拒绝。展开只决定"注入哪些名字"，
//! 可用性、外部会话、SSH 白名单等校验照旧在注入时做。

use super::super::MAX_INJECT;
use super::{codes, fold, SecretEnvStore};
use crate::security::error::SecurityError;

impl SecretEnvStore<'_> {
    pub fn expand_groups(
        &self,
        names: &[String],
        groups: &[String],
    ) -> Result<Vec<String>, SecurityError> {
        if groups.is_empty() {
            return Ok(names.to_vec());
        }
        let known = self.groups()?;
        let mut expanded = names.to_vec();
        for wanted in groups {
            let group = known
                .iter()
                .find(|group| fold(&group.name) == fold(wanted))
                .ok_or_else(|| {
                    SecurityError::Validation(format!(
                        "{}: 没有名为「{}」的密钥变量组；先用 secret_env list 查看现有分组",
                        codes::SECRET_ENV_GROUP_NOT_FOUND,
                        wanted.trim()
                    ))
                })?;
            for member in &group.members {
                if !expanded.contains(member) {
                    expanded.push(member.clone());
                }
            }
        }
        if expanded.len() > MAX_INJECT {
            return Err(SecurityError::Validation(format!(
                "SECRET_ENV_BATCH: 展开分组后共 {} 个变量，一条命令最多注入 {MAX_INJECT} 个",
                expanded.len()
            )));
        }
        Ok(expanded)
    }
}
