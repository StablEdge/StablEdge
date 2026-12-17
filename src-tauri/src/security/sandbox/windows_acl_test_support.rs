//! 遮挡单元用例共用的夹具（不起 AppContainer、不需要管理员）：临时目录布局、只需格式合法的假 SID、
//! 按 SID 列 ACE、整份 DACL 快照与「控制位预热」。
//!
//! 本模块挂在 `windows_acl_deny` 下，但持久授权的用例（`windows_grant_*_tests`、`windows_mask_verify_tests`）
//! 也用，所以对外的项一律 `pub(in crate::security::sandbox)`（`pub(super)` 只到 `windows_acl_deny`）。

use crate::security::sandbox::windows_acl::{grant_directory, revoke_path_access};
use crate::security::sandbox::windows_acl_detach::DetachContext;
use crate::security::sandbox::windows_acl_edit::ACCESS_ALLOWED_ACE_TYPE;
use crate::security::sandbox::windows_acl_image::{
    is_app_package_allow, is_inherited, is_protected, read_image, write_aces, DaclImage,
};
use crate::security::sandbox::{
    NetworkPolicy, RuntimeKind, SandboxPolicy, SANDBOX_DEFAULT_CPU_PERCENT,
    SANDBOX_DEFAULT_MEMORY_BYTES, SANDBOX_MAX_OUTPUT_BYTES,
};
use rappct::acl::AccessMask;
use rappct::sid::AppContainerSid;
use std::fs;
use std::path::{Path, PathBuf};
use windows::Win32::Security::INHERITED_ACE;
use windows::Win32::Storage::FileSystem::FILE_TRAVERSE;

/// 每个子授权都 ≤ u32::MAX（超出的会被解析钳成 4294967295，几个假 SID 就成了同一个）。
pub(in crate::security::sandbox) const SID: &str =
    "S-1-15-2-3500000001-3500000002-3500000003-3500000004-3500000005-3500000006-3500000007";
/// 并发用例里的第二次运行。
pub(in crate::security::sandbox) const SID_B: &str =
    "S-1-15-2-3700000001-3700000002-3700000003-3700000004-3700000005-3700000006-3700000007";
/// 只用来预热控制位的 SID。
const WARM_SID: &str =
    "S-1-15-2-3800000001-3800000002-3800000003-3800000004-3800000005-3800000006-3800000007";
/// 与 `windows.rs` 的授权同口径的读 / 读写掩码（目录读 + 遍历；外加写）。
pub(in crate::security::sandbox) const DIRECTORY_READ: u32 =
    AccessMask::FILE_GENERIC_READ.0 | FILE_TRAVERSE.0;
pub(in crate::security::sandbox) const DIRECTORY_READ_WRITE: u32 =
    DIRECTORY_READ | AccessMask::FILE_GENERIC_WRITE.0;
const TIMEOUT_SECS: u64 = 30;
/// ACE 头里类型、标志字节的偏移。
const ACE_TYPE_OFFSET: usize = 0;
const ACE_FLAGS_OFFSET: usize = 1;
/// 允许 / 拒绝型 ACE 里掩码的偏移与长度（4 字节头之后）。
const ACE_MASK_OFFSET: usize = 4;
const ACE_MASK_LEN: usize = 4;
/// 允许 / 拒绝型 ACE 里 SID 的起始偏移。
const ACE_SID_OFFSET: usize = 8;

/// 一条 ACE 的类型、标志、掩码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::security::sandbox) struct Ace {
    pub kind: u8,
    pub flags: u8,
    pub mask: u32,
}

impl Ace {
    pub(in crate::security::sandbox) fn inherited(self) -> bool {
        u32::from(self.flags) & INHERITED_ACE.0 != 0
    }
    pub(in crate::security::sandbox) fn allows(self) -> bool {
        self.kind == ACCESS_ALLOWED_ACE_TYPE
    }
}

fn mask_of(ace: &[u8]) -> u32 {
    let mut bytes = [0_u8; ACE_MASK_LEN];
    bytes.copy_from_slice(&ace[ACE_MASK_OFFSET..ACE_MASK_OFFSET + ACE_MASK_LEN]);
    u32::from_le_bytes(bytes)
}

/// `sid` 的二进制形式。
fn sid_bytes(sid: &str) -> Vec<u8> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::ConvertStringSidToSidW;
    use windows::Win32::Security::{GetLengthSid, PSID};
    let sid_w: Vec<u16> = sid.encode_utf16().chain([0]).collect();
    let mut psid = PSID::default();
    unsafe {
        ConvertStringSidToSidW(PCWSTR(sid_w.as_ptr()), &mut psid).unwrap();
        let length = usize::try_from(GetLengthSid(psid)).unwrap();
        let bytes = std::slice::from_raw_parts(psid.0 as *const u8, length).to_vec();
        let _ = LocalFree(Some(HLOCAL(psid.0)));
        bytes
    }
}

/// `path` 的 DACL 里属于 `sid` 的 ACE，按 DACL 次序。
pub(in crate::security::sandbox) fn aces_of(path: &Path, sid: &str) -> Vec<Ace> {
    let target = sid_bytes(sid);
    read_image(path)
        .unwrap()
        .aces
        .iter()
        .filter(|ace| ace.get(ACE_SID_OFFSET..ACE_SID_OFFSET + target.len()) == Some(&target[..]))
        .map(|ace| Ace {
            kind: ace[ACE_TYPE_OFFSET],
            flags: ace[ACE_FLAGS_OFFSET],
            mask: mask_of(ace),
        })
        .collect()
}

pub(in crate::security::sandbox) fn aces(path: &Path) -> Vec<Ace> {
    aces_of(path, SID)
}

/// `path` 上继承来的 AppContainer / 能力 SID 允许 ACE 的掩码。
pub(in crate::security::sandbox) fn inherited_app_package_allows(path: &Path) -> Vec<u32> {
    read_image(path)
        .unwrap()
        .aces
        .iter()
        .filter(|ace| is_inherited(ace) && is_app_package_allow(ace))
        .map(|ace| mask_of(ace))
        .collect()
}

pub(in crate::security::sandbox) fn protected(path: &Path) -> bool {
    is_protected(&read_image(path).unwrap())
}

/// `path` 的 ACE 里去掉全部 AppContainer / 能力 SID 的（用户、SYSTEM、管理员等的那部分）。
pub(in crate::security::sandbox) fn non_app_package(aces: &[Vec<u8>]) -> Vec<Vec<u8>> {
    let sid_authority_15 = |ace: &Vec<u8>| {
        let mut allow = ace.clone();
        allow[ACE_TYPE_OFFSET] = ACCESS_ALLOWED_ACE_TYPE;
        is_app_package_allow(&allow)
    };
    aces.iter()
        .filter(|ace| !sid_authority_15(ace))
        .cloned()
        .collect()
}

/// `home/AppData/Roaming/StablEdge` = 应用数据根 P；P 里有机密文件、快照根 R（运行根）与
/// 豁免子树 E；`home/Programs/StablEdge` = 安装目录。
pub(in crate::security::sandbox) struct Layout {
    pub _tmp: tempfile::TempDir,
    pub home: PathBuf,
    pub app_data: PathBuf,
    pub install: PathBuf,
    pub secret: PathBuf,
    pub snapshot: PathBuf,
    pub exempt: PathBuf,
}

pub(in crate::security::sandbox) fn layout() -> Layout {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let app_data = home.join("AppData").join("Roaming").join("StablEdge");
    let install = home.join("Programs").join("StablEdge");
    let snapshot = app_data.join("ss").join("snap-1");
    let exempt = app_data.join("threads").join("out");
    for dir in [&install.join("bin"), &snapshot, &exempt, &home.join("tmp")] {
        fs::create_dir_all(dir).unwrap();
    }
    let secret = app_data.join("config.json");
    fs::write(&secret, b"{}").unwrap();
    fs::write(snapshot.join("run.py"), b"print(1)").unwrap();
    fs::write(exempt.join("result.txt"), b"ok").unwrap();
    fs::write(install.join("bin").join("tool.exe"), b"MZ").unwrap();
    let home = home.canonicalize().map(|path| strip(&path)).unwrap();
    let real = |path: &Path| home.join(path.strip_prefix(tmp.path().join("home")).unwrap());
    let layout = Layout {
        app_data: real(&app_data),
        install: real(&install),
        secret: real(&secret),
        snapshot: real(&snapshot),
        exempt: real(&exempt),
        home,
        _tmp: tmp,
    };
    warm_up(&layout.home);
    layout
}

fn strip(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
}

/// 新建目录的控制位不带 SE_DACL_AUTO_INHERITED，任何一次铺子树都会把它置上（与断开继承无关）。
/// 先用别的 SID 授一次再撤一次，让「之前 / 之后」的整份 DACL 可以逐字节比较。
pub(in crate::security::sandbox) fn warm_up(root: &Path) {
    let sid = AppContainerSid::from_sddl(WARM_SID);
    grant_directory(&sid, root, DIRECTORY_READ).unwrap();
    revoke_path_access(root, WARM_SID).unwrap();
}

pub(in crate::security::sandbox) fn policy(l: &Layout) -> SandboxPolicy {
    SandboxPolicy {
        executable_roots: Vec::new(),
        readonly_roots: vec![l.snapshot.clone()],
        writable_roots: vec![l.home.clone()],
        temp_root: l.home.join("tmp"),
        network: NetworkPolicy::Deny,
        runtime: RuntimeKind::Python,
        timeout_secs: TIMEOUT_SECS,
        max_output_bytes: SANDBOX_MAX_OUTPUT_BYTES,
        memory_bytes: SANDBOX_DEFAULT_MEMORY_BYTES,
        cpu_percent: SANDBOX_DEFAULT_CPU_PERCENT,
    }
}

/// 残留标记放在布局以外的临时目录（不进 `walk`），恢复走真实写盘。
pub(in crate::security::sandbox) fn context(journal: &tempfile::TempDir) -> DetachContext {
    DetachContext::new(journal.path().to_path_buf(), write_aces)
}

/// `root` 及其下全部路径（先序）。
pub(in crate::security::sandbox) fn walk(root: &Path) -> Vec<PathBuf> {
    let mut paths = vec![root.to_path_buf()];
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            paths.extend(walk(&entry.path()));
        }
    }
    paths
}

/// 每条路径的整份 DACL（控制位 + 每条 ACE 的原始字节）。
pub(in crate::security::sandbox) fn images(paths: &[PathBuf]) -> Vec<(PathBuf, DaclImage)> {
    paths
        .iter()
        .map(|path| (path.clone(), read_image(path).unwrap()))
        .collect()
}
