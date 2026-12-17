//! 命令输出打码：把已注入的密钥值替换成 `***NAME***`，再交给模型与前端卡片。

use super::SecretValue;

/// 短于此长度的值不打码：替换 1~3 个字符会把正常输出搅得面目全非，且几乎不构成泄露。
pub const MIN_MASK_LEN: usize = 4;

#[derive(Default)]
pub struct Masker {
    /// 按值长度降序，避免短值先替换把长值切碎。
    rules: Vec<(String, String)>,
}

impl std::fmt::Debug for Masker {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Masker({} rules)", self.rules.len())
    }
}

impl Masker {
    pub fn new(secrets: &[SecretValue]) -> Self {
        let mut rules: Vec<(String, String)> = secrets
            .iter()
            .filter(|secret| secret.value.len() >= MIN_MASK_LEN)
            .map(|secret| (secret.value.clone(), format!("***{}***", secret.name)))
            .collect();
        rules.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        Self { rules }
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    pub fn apply(&self, text: &str) -> String {
        let mut out = text.to_owned();
        for (value, placeholder) in &self.rules {
            if out.contains(value.as_str()) {
                out = out.replace(value.as_str(), placeholder);
            }
        }
        out
    }
}
