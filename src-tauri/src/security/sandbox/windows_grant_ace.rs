//! 持久授权遍历与核验用的 ACE 纯函数（仅 Windows，不碰文件系统，单测全覆盖）。
//!
//! ACE 一律按原始字节处理：4 字节头（类型、标志、大小）+ 4 字节掩码 + SID。只认允许 / 拒绝两种
//! 基本类型，别的类型（对象 ACE、审核 ACE 等）原样保留、不当作任何 SID 的 ACE。

use super::windows_acl_edit::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE};
use super::windows_acl_image::{is_inherited, ACE_FLAGS_OFFSET};
use windows::Win32::Security::{CONTAINER_INHERIT_ACE, INHERITED_ACE, OBJECT_INHERIT_ACE};

const ACE_HEADER_LEN: usize = 4;
const ACE_MASK_LEN: usize = 4;
const ACE_MASK_OFFSET: usize = ACE_HEADER_LEN;
const ACE_SID_OFFSET: usize = ACE_HEADER_LEN + ACE_MASK_LEN;
/// SID 里子授权个数所在的偏移（修订号之后）。
const SID_SUB_AUTHORITY_COUNT_OFFSET: usize = 1;
/// SID 的定长部分：修订号、子授权个数、6 字节颁发机构。
const SID_FIXED_LEN: usize = 8;
const SID_SUB_AUTHORITY_LEN: usize = 4;
/// 根上那条显式授权的继承标志：对象继承 + 容器继承。
pub(super) const ROOT_FLAGS: u8 = (OBJECT_INHERIT_ACE.0 | CONTAINER_INHERIT_ACE.0) as u8;
const INHERITED_FLAG: u8 = INHERITED_ACE.0 as u8;
/// 上面两处 `as u8` 用到的继承标志并集：编译期确认它装得进 ACE 头的一个标志字节，截断不丢位。
const ACE_FLAG_BITS: u32 = OBJECT_INHERIT_ACE.0 | CONTAINER_INHERIT_ACE.0 | INHERITED_ACE.0;
const _: () = assert!(ACE_FLAG_BITS <= u8::MAX as u32);

pub(super) fn ace_flags(ace: &[u8]) -> u8 {
    ace.get(ACE_FLAGS_OFFSET).copied().unwrap_or_default()
}

pub(super) fn ace_mask(ace: &[u8]) -> Option<u32> {
    let bytes = ace.get(ACE_MASK_OFFSET..ACE_MASK_OFFSET + ACE_MASK_LEN)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

fn is_allow(ace: &[u8]) -> bool {
    ace.first() == Some(&ACCESS_ALLOWED_ACE_TYPE)
}

/// 允许 / 拒绝型 ACE 里的 SID 字节（按子授权个数截出，不含尾部填充）；别的类型返回 `None`。
pub(super) fn ace_sid(ace: &[u8]) -> Option<&[u8]> {
    let kind = *ace.first()?;
    if kind != ACCESS_ALLOWED_ACE_TYPE && kind != ACCESS_DENIED_ACE_TYPE {
        return None;
    }
    let count = usize::from(*ace.get(ACE_SID_OFFSET + SID_SUB_AUTHORITY_COUNT_OFFSET)?);
    ace.get(ACE_SID_OFFSET..ACE_SID_OFFSET + SID_FIXED_LEN + count * SID_SUB_AUTHORITY_LEN)
}

fn is_for(ace: &[u8], sid: &[u8]) -> bool {
    ace_sid(ace) == Some(sid)
}

/// 手工拼一条允许 ACE：SID 长度恒为 4 的倍数，整条天然按 DWORD 对齐。
pub(super) fn allow_ace(flags: u8, mask: u32, sid: &[u8]) -> Vec<u8> {
    let size = u16::try_from(ACE_SID_OFFSET + sid.len()).unwrap_or(u16::MAX);
    let mut ace = vec![ACCESS_ALLOWED_ACE_TYPE, flags];
    ace.extend_from_slice(&size.to_le_bytes());
    ace.extend_from_slice(&mask.to_le_bytes());
    ace.extend_from_slice(sid);
    ace
}

/// 后代上的继承副本标志：目录继续往下传（OI|CI|ID），文件只有 ID（与系统自动继承的结果一致）。
pub(super) fn descendant_flags(is_dir: bool) -> u8 {
    if is_dir {
        ROOT_FLAGS | INHERITED_FLAG
    } else {
        INHERITED_FLAG
    }
}

fn is_root_grant(ace: &[u8], sid: &[u8]) -> bool {
    !is_inherited(ace) && is_allow(ace) && is_for(ace, sid) && ace_flags(ace) & ROOT_FLAGS != 0
}

/// 根：本 SID 的显式可继承允许恰好一条且就是想要的那条时不改（返回 `None`）；否则换成恰好一条，
/// 插在第一条继承 ACE 之前（显式在前、继承在后的规范次序）。
pub(super) fn with_root_grant(aces: &[Vec<u8>], sid: &[u8], mask: u32) -> Option<Vec<Vec<u8>>> {
    let desired = allow_ace(ROOT_FLAGS, mask, sid);
    let existing: Vec<&Vec<u8>> = aces.iter().filter(|ace| is_root_grant(ace, sid)).collect();
    if existing.len() == 1 && existing[0] == &desired {
        return None;
    }
    let mut kept: Vec<Vec<u8>> = aces
        .iter()
        .filter(|ace| !is_root_grant(ace, sid))
        .cloned()
        .collect();
    let at = kept
        .iter()
        .position(|ace| is_inherited(ace))
        .unwrap_or(kept.len());
    kept.insert(at, desired);
    Some(kept)
}

/// 后代：本 SID 的继承允许恰好一条且就是想要的副本时不改；否则去掉本 SID 的其他继承允许、追加一条。
pub(super) fn with_inherited_grant(
    aces: &[Vec<u8>],
    sid: &[u8],
    mask: u32,
    is_dir: bool,
) -> Option<Vec<Vec<u8>>> {
    let desired = allow_ace(descendant_flags(is_dir), mask, sid);
    let ours = |ace: &Vec<u8>| is_inherited(ace) && is_allow(ace) && is_for(ace, sid);
    let existing: Vec<&Vec<u8>> = aces.iter().filter(|ace| ours(ace)).collect();
    if existing.len() == 1 && existing[0] == &desired {
        return None;
    }
    let mut kept: Vec<Vec<u8>> = aces.iter().filter(|ace| !ours(ace)).cloned().collect();
    kept.push(desired);
    Some(kept)
}

/// 撤销：删掉本 SID 的全部 ACE（显式、继承、允许、拒绝）；一条都没有时返回 `None`。
pub(super) fn without_sid(aces: &[Vec<u8>], sid: &[u8]) -> Option<Vec<Vec<u8>>> {
    let kept: Vec<Vec<u8>> = aces
        .iter()
        .filter(|ace| !is_for(ace, sid))
        .cloned()
        .collect();
    (kept.len() != aces.len()).then_some(kept)
}

/// 清掉继承来的、SID 在 `sids` 里的允许；一条都没有时返回 `None`。
pub(super) fn without_inherited_allows(aces: &[Vec<u8>], sids: &[Vec<u8>]) -> Option<Vec<Vec<u8>>> {
    let doomed = |ace: &Vec<u8>| {
        is_inherited(ace) && is_allow(ace) && sids.iter().any(|sid| is_for(ace, sid))
    };
    let kept: Vec<Vec<u8>> = aces.iter().filter(|ace| !doomed(ace)).cloned().collect();
    (kept.len() != aces.len()).then_some(kept)
}

/// 越权：允许型、SID 在 `sids` 里、掩码超出 `allowed`（应用数据类 P 上只放行通道权限）。
pub(super) fn exceeds(ace: &[u8], sids: &[Vec<u8>], allowed: u32) -> bool {
    is_allow(ace)
        && sids.iter().any(|sid| is_for(ace, sid))
        && ace_mask(ace).is_some_and(|mask| mask & !allowed != 0)
}

#[cfg(test)]
#[path = "windows_grant_ace_tests.rs"]
mod tests;
