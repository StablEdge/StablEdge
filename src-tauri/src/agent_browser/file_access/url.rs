//! `file://` URL → 本地路径的严格转换：只认本机的绝对路径（Windows 上是盘符路径），其余形态一律拒绝。
//!
//! 这里只做「URL 能不能安全地对应到一个本地路径」，不做范围判定：范围交给
//! [`super::FileAccessJudge`]（即 fs_guard 那一套），它会 canonicalize 后再比对，
//! 大小写、8.3 短名、联接与符号链接都在那一步折叠。
//!
//! URL 本身的检查各系统一样，都在这个文件；路径从哪起头、段名里不许有什么随系统变，在
//! [`super::local_form`]。

use super::codes::{
    DEVICE_DETECTION_DECODES, DEVICE_PATH_MARKERS, FILE_SCHEME, FORBIDDEN_ENCODED_SEQUENCES,
    MAX_PATH_LEADING_SLASHES, MAX_URL_LEADING_SLASHES,
};
use super::local_form::{check_local_path, check_url_shape, UNMAPPABLE_URL};
use std::path::PathBuf;
use url::Url;

/// 把 `file://` URL 转成本地绝对路径；不合规时返回拒绝原因（不带错误码前缀）。
///
/// WHATWG 解析已经做掉的：`localhost` 主机归空、反斜杠转 `/`、`..` 与 `%2e%2e` 折叠。
/// 这里再拒绝：
/// - 带主机名（UNC / 网络共享）：判定本身的 canonicalize 就会去连远端，泄露 NTLM 凭据；
/// - 编码后的分隔符与 NUL（`%5c` `%2f` `%00`）：解码后会改变路径切分；
/// - 非盘符前缀（`\\?\`、`\\.\`、UNC）与不带根的盘符相对路径；设备 / UNC 形态在解析前后各识别
///   一次（`reject_device_forms`）：解析会把 `////./C:/a` 折叠得像普通盘符路径，只看解析结果会漏；
/// - 备用数据流、通配字符、控制字符、末尾点或空格（Windows 会静默去掉，变成别名）、
///   保留设备名。
///
/// 最后两条里「盘符」「备用数据流」「保留设备名」是 Windows 的形态；没有盘符的系统上换成「从根起头、
/// 段名里没有控制字符」（[`super::local_form`]）。前面几条各系统都拒：多出来的斜杠和 `//./` 在
/// 没有盘符的系统上不是设备路径，但正常的地址也不这样写，一起拒掉省得两边规则不一样。
pub fn file_url_to_path(raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    if let Some(rest) = strip_file_scheme(raw) {
        reject_device_forms(rest, MAX_URL_LEADING_SLASHES)?;
    }
    let url = Url::parse(raw).map_err(|e| format!("invalid file URL: {e}"))?;
    if url.scheme() != FILE_SCHEME {
        return Err(format!("not a file URL (scheme `{}`)", url.scheme()));
    }
    if url.host_str().is_some_and(|host| !host.is_empty()) {
        return Err("file URLs with a host (UNC / network share) are not allowed".to_string());
    }
    reject_device_forms(url.path(), MAX_PATH_LEADING_SLASHES)?;
    let encoded = url.path().to_ascii_lowercase();
    if let Some(sequence) = FORBIDDEN_ENCODED_SEQUENCES
        .iter()
        .find(|sequence| encoded.contains(*sequence))
    {
        return Err(format!(
            "file URL contains an encoded separator or NUL (`{sequence}`)"
        ));
    }
    check_url_shape(&url)?;
    let path = url.to_file_path().map_err(|_| UNMAPPABLE_URL.to_string())?;
    check_local_path(&path)?;
    Ok(path)
}

/// `file:` 之后的部分（不区分大小写）；不是 `file:` 开头返回 `None`，交给解析后的 scheme 检查。
fn strip_file_scheme(raw: &str) -> Option<&str> {
    let scheme = raw.get(..FILE_SCHEME.len())?;
    let rest = raw[FILE_SCHEME.len()..].strip_prefix(':')?;
    scheme.eq_ignore_ascii_case(FILE_SCHEME).then_some(rest)
}

/// 识别设备命名空间 / 免解析前缀 / UNC 形态：先按 [`DEVICE_DETECTION_DECODES`] 还原编码与
/// 分隔符写法，再看前导斜杠是否超过 `max_leading_slashes`、是否含 `//./` / `//?/`。
/// 解析前用原始串（`file:` 之后），解析后用 URL 路径，两处只差允许的前导斜杠数。
fn reject_device_forms(text: &str, max_leading_slashes: usize) -> Result<(), String> {
    let mut decoded = text
        .trim_matches(|c: char| c.is_ascii_control() || c == ' ')
        .to_ascii_lowercase();
    for &(from, to) in DEVICE_DETECTION_DECODES {
        decoded = decoded.replace(from, to);
    }
    let leading = decoded.chars().take_while(|c| *c == '/').count();
    if leading > max_leading_slashes {
        return Err("file URL has extra leading slashes (UNC / device path)".to_string());
    }
    if let Some(marker) = DEVICE_PATH_MARKERS
        .iter()
        .find(|marker| decoded.contains(*marker))
    {
        return Err(format!(
            "file URL contains a device path marker (`{marker}`)"
        ));
    }
    Ok(())
}
