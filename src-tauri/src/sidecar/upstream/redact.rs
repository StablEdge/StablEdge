//! 回包打码（对齐稿 v0.1 §3.4「回传前把这把 Key 的明文和片段替换成 `***`」）。
//!
//! 上游的报错常把收到的 Key 原样回显（如「Incorrect API key provided: sk-…」）。回包是流，Key 可能被
//! 拆在两块里，所以每次只放出确定安全的部分：替换完后留下「最长明文 - 1」字节的尾巴，等下一块拼上
//! 再判。流结束时 [`Redactor::finish`] 放出剩下的尾巴。
//!
//! 明文和尾巴（可能是半截 Key）都放在 [`Zeroizing`] 里，析构时清零。

use zeroize::Zeroizing;

use super::authority::SecretHeader;

/// 替换成的掩码。
pub(crate) const MASK: &[u8] = b"***";

pub(crate) struct Redactor {
    /// 按长度从长到短：长的先匹配，短片段不会把长明文切碎。
    secrets: Vec<Zeroizing<Vec<u8>>>,
    hold: usize,
    tail: Zeroizing<Vec<u8>>,
}

impl Redactor {
    /// 空串忽略；没有要打码的就是直通。
    pub(crate) fn new<'a>(secrets: impl IntoIterator<Item = &'a SecretHeader>) -> Self {
        let mut secrets: Vec<Zeroizing<Vec<u8>>> = secrets
            .into_iter()
            .filter(|s| !s.is_empty())
            .map(|s| Zeroizing::new(s.as_bytes().to_vec()))
            .collect();
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
        let hold = secrets.first().map_or(0, |s| s.len() - 1);
        Self {
            secrets,
            hold,
            tail: Zeroizing::new(Vec::new()),
        }
    }

    pub(crate) fn is_passthrough(&self) -> bool {
        self.secrets.is_empty()
    }

    /// 一整段（响应头的值）打码。
    pub(crate) fn redact_str(&self, value: &str) -> String {
        if self.is_passthrough() {
            return value.to_owned();
        }
        String::from_utf8_lossy(&self.replace(value.as_bytes())).into_owned()
    }

    /// 喂一块，返回现在可以放出的字节（可能为空）。
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Vec<u8> {
        if self.is_passthrough() {
            return chunk.to_vec();
        }
        let mut joined = Zeroizing::new(std::mem::take(&mut *self.tail));
        joined.extend_from_slice(chunk);
        let mut replaced = self.replace(&joined);
        let keep = replaced.len().min(self.hold);
        *self.tail = replaced.split_off(replaced.len() - keep);
        replaced
    }

    /// 流结束：放出剩下的尾巴。
    pub(crate) fn finish(&mut self) -> Vec<u8> {
        std::mem::take(&mut *self.tail)
    }

    fn replace(&self, input: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len());
        let mut i = 0;
        'scan: while i < input.len() {
            for secret in &self.secrets {
                if input[i..].starts_with(secret) {
                    out.extend_from_slice(MASK);
                    i += secret.len();
                    continue 'scan;
                }
            }
            out.push(input[i]);
            i += 1;
        }
        out
    }
}

#[cfg(test)]
#[path = "redact_tests.rs"]
mod tests;
