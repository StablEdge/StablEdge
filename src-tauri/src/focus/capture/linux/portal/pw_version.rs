//! PipeWire 运行库的版本：进日志，方便对照用户机器上的 PipeWire；probe 用它拒掉比支持下限还老的库。
//! 单测顺带确认真的链接上了 libpipewire-0.3（staging 试编时 `cargo test --lib focus::capture::linux::portal`
//! 就会走到这里）。

use std::ffi::CStr;

/// 支持的最老运行库：Ubuntu 22.04 的 0.3.48，也是出包镜像里编译用的头文件版本。
const MINIMUM: (u32, u32, u32) = (0, 3, 48);

/// 把 `1.0.5`、`0.3.48` 这样的版本串拆成三段；缺段或不是数字时为空。
fn parse(version: &str) -> Option<(u32, u32, u32)> {
    let mut parts = version.trim().split('.').map(str::parse::<u32>);
    let major = parts.next()?.ok()?;
    let minor = parts.next()?.ok()?;
    let micro = parts.next()?.ok()?;
    Some((major, minor, micro))
}

/// 运行库太老时的不可用原因；版本串读不懂时不拦（只记日志），免得误伤改过版本号的发行版。
pub(super) fn too_old(version: &str) -> Option<String> {
    let Some(found) = parse(version) else {
        tracing::info!(version, "focus portal: unrecognised libpipewire version");
        return None;
    };
    (found < MINIMUM).then(|| {
        let (major, minor, micro) = MINIMUM;
        format!("pipewire {version} is older than {major}.{minor}.{micro}")
    })
}

/// 运行时加载的 libpipewire 版本，例如 `1.0.5`；库返回空指针时为空串。
pub(super) fn library_version() -> String {
    // SAFETY: 只读库内的静态字符串，不需要先 pw_init，也不碰任何 PipeWire 对象。
    let raw = unsafe { pipewire::sys::pw_get_library_version() };
    if raw.is_null() {
        return String::new();
    }
    // SAFETY: 上面判过非空；PipeWire 保证它是以 NUL 结尾、随库常驻的字符串。
    unsafe { CStr::from_ptr(raw) }
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_against_a_pipewire_runtime_that_reports_its_version() {
        let version = library_version();
        let major = version.split('.').next().unwrap_or_default();
        assert!(
            major.parse::<u32>().is_ok(),
            "unexpected libpipewire version string: {version:?}"
        );
    }

    #[test]
    fn versions_below_the_minimum_are_rejected() {
        assert_eq!(parse("1.0.5"), Some((1, 0, 5)));
        assert_eq!(parse("0.3"), None);
        assert!(too_old("0.3.47").is_some());
        assert!(too_old("0.3.48").is_none());
        assert!(too_old("1.4.11").is_none());
        assert!(too_old("weird").is_none());
    }
}
