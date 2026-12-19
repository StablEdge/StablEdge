//! 沙箱后端对「在里面跑的 Skill 脚本」有哪些得事先告诉模型的限制。
//!
//! 只放后端的固定性质：编译期就定了，运行中不变，由后端自己声明，这里转出给宿主别的部分。现在只有
//! 「不能监听」一项，用处是启动 sidecar 时告诉它（`sidecar/launch_env.rs`），它据此在 `run_script` 的
//! 参数说明后面多写一句。
//!
//! 为什么要事先说、不等出错再说：监听被拒时，脚本自己拿到一个权限错误然后退出，宿主并不知情，
//! 结果里没有地方补这句话。
//!
//! 没声明不等于「能监听」：别的平台的后端各有各的规则，只是没有作这一项声明，给模型的文字因此不变。

/// 这个平台的沙箱后端有没有声明「脚本不能监听」（TCP 端口和 Unix 套接字上的 `listen()` 都失败）。
pub(crate) fn scripts_cannot_listen() -> bool {
    #[cfg(target_os = "linux")]
    {
        super::linux_args::SCRIPTS_CANNOT_LISTEN
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::scripts_cannot_listen;

    /// 现在只有 Linux 的后端作了这项声明。别的平台变成 true 会改掉给模型的文字，得是有意的。
    #[test]
    fn only_the_linux_backend_declares_it() {
        assert_eq!(scripts_cannot_listen(), cfg!(target_os = "linux"));
    }
}
