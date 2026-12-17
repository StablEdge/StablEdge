//! oneshot 超时回执（#5、#6、#19）：超时被宿主回收时，把回收前已产生的输出带回 sidecar。
//!
//! 错误体沿用统一信封，`type` 仍是 `SandboxTimeout`（旧消费方按它识别超时），另加稳定的
//! [`SHELL_TIMEOUT_CODE`] 与部分输出字段。字段名是跨进程契约，与
//! `python/app/tools/shell_timeout.py` 逐字一致（`python/app/tools/test_shell_timeout.py` 校验）。
//!
//! 部分输出在路由里先打码（`secret_env::Injection::finish`）再交给这里截断，截断点不会切出密钥前缀。

use super::exec::OneshotOutput;

/// 超时错误体里标识「oneshot 超时且带部分输出」的稳定错误码。
pub const SHELL_TIMEOUT_CODE: &str = "SHELL_TIMEOUT";
/// 错误体 `type`：与 [`super::error::SecurityError::SandboxTimeout`] 同名，旧消费方无需改动。
pub const SHELL_TIMEOUT_TYPE: &str = "SandboxTimeout";
pub const FIELD_TYPE: &str = "type";
pub const FIELD_MESSAGE: &str = "message";
pub const FIELD_CODE: &str = "code";
pub const FIELD_TIMEOUT_SECS: &str = "timeout_secs";
pub const FIELD_PARTIAL_STDOUT: &str = "partial_stdout";
pub const FIELD_PARTIAL_STDERR: &str = "partial_stderr";
pub const FIELD_PARTIAL_TRUNCATED: &str = "partial_truncated";

/// 每条流带回的部分输出上限（字节）。保留末尾：超时现场在输出最后，开头多半是启动噪音。
pub const SHELL_TIMEOUT_PARTIAL_MAX_BYTES: usize = 8_192;
const PARTIAL_TRUNCATED_PREFIX: &str = "... [earlier output truncated]\n";

/// 超时现场：秒数与打码、截断后的部分输出。
#[derive(Debug)]
pub struct ShellTimeoutDetail {
    pub secs: u64,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

impl ShellTimeoutDetail {
    /// 由（已打码的）部分输出构造，每条流按 [`SHELL_TIMEOUT_PARTIAL_MAX_BYTES`] 保留末尾。
    pub fn from_partial(secs: u64, partial: OneshotOutput) -> Self {
        let OneshotOutput {
            mut stdout,
            mut stderr,
            truncated,
            ..
        } = partial;
        let cut = keep_tail(&mut stdout, SHELL_TIMEOUT_PARTIAL_MAX_BYTES)
            | keep_tail(&mut stderr, SHELL_TIMEOUT_PARTIAL_MAX_BYTES);
        Self {
            secs,
            stdout,
            stderr,
            truncated: truncated || cut,
        }
    }

    /// 统一信封里 `error` 对象的内容。
    pub fn error_object(&self, message: String) -> serde_json::Value {
        let mut error = serde_json::Map::new();
        error.insert(FIELD_TYPE.into(), SHELL_TIMEOUT_TYPE.into());
        error.insert(FIELD_MESSAGE.into(), message.into());
        error.insert(FIELD_CODE.into(), SHELL_TIMEOUT_CODE.into());
        error.insert(FIELD_TIMEOUT_SECS.into(), self.secs.into());
        error.insert(FIELD_PARTIAL_STDOUT.into(), self.stdout.clone().into());
        error.insert(FIELD_PARTIAL_STDERR.into(), self.stderr.clone().into());
        error.insert(FIELD_PARTIAL_TRUNCATED.into(), self.truncated.into());
        serde_json::Value::Object(error)
    }
}

/// 只保留末尾 `max` 字节（向后挪到 UTF-8 字符边界），前面补截断提示。返回是否截断。
fn keep_tail(s: &mut String, max: usize) -> bool {
    if s.len() <= max {
        return false;
    }
    let mut start = s.len() - max;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    *s = format!("{PARTIAL_TRUNCATED_PREFIX}{}", &s[start..]);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn partial(stdout: &str, stderr: &str) -> OneshotOutput {
        OneshotOutput {
            stdout: stdout.into(),
            stderr: stderr.into(),
            exit_code: -1,
            truncated: false,
        }
    }

    #[test]
    fn short_partial_output_is_kept_verbatim() {
        let detail = ShellTimeoutDetail::from_partial(5, partial("built 3/10", "warn"));
        assert_eq!(detail.stdout, "built 3/10");
        assert_eq!(detail.stderr, "warn");
        assert!(!detail.truncated);
    }

    #[test]
    fn partial_output_over_cap_keeps_tail_on_char_boundary() {
        let long = format!("{}末尾", "中".repeat(SHELL_TIMEOUT_PARTIAL_MAX_BYTES));
        let detail = ShellTimeoutDetail::from_partial(5, partial(&long, ""));
        assert!(detail.truncated);
        assert!(detail.stdout.starts_with(PARTIAL_TRUNCATED_PREFIX));
        assert!(detail.stdout.ends_with("末尾"));
        let kept = detail.stdout.len() - PARTIAL_TRUNCATED_PREFIX.len();
        assert!(kept <= SHELL_TIMEOUT_PARTIAL_MAX_BYTES);
    }

    #[test]
    fn error_object_carries_contract_fields() {
        let detail = ShellTimeoutDetail::from_partial(7, partial("out", "err"));
        let error = detail.error_object("Sandbox timeout after 7s".into());
        assert_eq!(error[FIELD_TYPE], SHELL_TIMEOUT_TYPE);
        assert_eq!(error[FIELD_CODE], SHELL_TIMEOUT_CODE);
        assert_eq!(error[FIELD_TIMEOUT_SECS], 7);
        assert_eq!(error[FIELD_PARTIAL_STDOUT], "out");
        assert_eq!(error[FIELD_PARTIAL_STDERR], "err");
        assert_eq!(error[FIELD_PARTIAL_TRUNCATED], false);
    }

    /// 契约锁值：字段名与 sidecar 常量逐字一致，改名必须两端同步。
    #[test]
    fn shell_timeout_contract_lock_values() {
        assert_eq!(SHELL_TIMEOUT_CODE, "SHELL_TIMEOUT");
        assert_eq!(SHELL_TIMEOUT_PARTIAL_MAX_BYTES, 8_192);
        assert_eq!(FIELD_PARTIAL_STDOUT, "partial_stdout");
        assert_eq!(FIELD_PARTIAL_STDERR, "partial_stderr");
    }
}
