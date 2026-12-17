use super::*;

#[path = "windows_options.rs"]
mod launch_options;

#[cfg(target_os = "windows")]
const SANDBOX_PLACEHOLDER_CAPABILITY: &str = "stabledgeSandboxPlaceholder";

#[cfg(target_os = "windows")]
#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_windows(
    entrypoint: &Path,
    python_executable: Option<&Path>,
    plugin_id: &str,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> std::io::Result<SandboxedChild> {
    use rappct::{
        acl::{grant_to_package, AccessMask, ResourcePath},
        launch::launch_in_container_with_io,
        AppContainerProfile, SecurityCapabilitiesBuilder,
    };

    // 启动参数（含隐藏控制台的 creation flags）只在 `launch_options` 里拼，这里只补环境块。
    let mut options = launch_options::worker_launch_options(
        entrypoint,
        python_executable,
        memory_mb,
        cpu_percent,
    )?;
    options.env = Some(launch_options::worker_environment(
        instance_id,
        handshake_token,
        data_dir,
    ));
    let executable = options.exe.clone();
    let profile_name = format!("stabledge.plugin.{}", plugin_id.replace('.', "-"));
    // description 必须非空：`CreateAppContainerProfile` 对 NULL 描述返回
    // E_INVALIDARG，而 rappct 的 `ensure` 会把 INVALID_PARAMETER 静默降级为
    // "只派生 SID 不注册 profile"——后续 `CreateProcessW` 找不到容器配置，
    // 报出误导性的 ERROR_FILE_NOT_FOUND（2026-08-03 沙箱 Worker 无法启动的根因）。
    let profile =
        AppContainerProfile::ensure(&profile_name, plugin_id, Some(plugin_id)).map_err(io_other)?;
    let read_execute = AccessMask(AccessMask::FILE_GENERIC_READ.0 | 0x0012_00A0);
    let package_root = entrypoint.parent().unwrap_or(entrypoint);
    ensure_directory_access(&profile, package_root, read_execute)?;
    if let Some(parent) = executable.parent() {
        ensure_directory_access(&profile, parent, read_execute)?;
    }
    if let Some(data_dir) = data_dir {
        // SQLite/WAL and similar embedded stores rotate and delete sidecar files. Generic
        // read/write alone omits DELETE and FILE_DELETE_CHILD, so include those two
        // file-lifecycle rights without granting execute or access outside this directory.
        let read_write_delete = AccessMask(
            AccessMask::FILE_GENERIC_READ.0 | AccessMask::FILE_GENERIC_WRITE.0 | 0x0001_0040,
        );
        ensure_directory_access(&profile, data_dir, read_write_delete)?;
    }
    // 运行时可执行文件与 Skill 脚本沙盒共用，DACL 读改写走同一把按路径的锁。
    crate::security::sandbox::windows_acl::with_path_acl_lock(&executable, || {
        grant_to_package(
            ResourcePath::File(executable.clone()),
            &profile.sid,
            read_execute,
        )
    })
    .map_err(io_other)?;
    let capabilities = SecurityCapabilitiesBuilder::new(&profile.sid)
        .with_named(&[SANDBOX_PLACEHOLDER_CAPABILITY])
        .build()
        .map_err(io_other)?;
    // 注意：AppContainer 内 `CreateProcessW` 会永不返回而不是失败，且 Job 的
    // ActiveProcessLimit 拦不住（实测卡在内核建进程之前）。子进程封禁在 Node
    // 层用 Permission Model 完成，见 `NODE_SANDBOX_FLAGS`。
    let mut launched = launch_in_container_with_io(&capabilities, &options).map_err(io_other)?;
    let stdin = launched.stdin.take().map(tokio::fs::File::from_std);
    let stdout = launched.stdout.take().map(tokio::fs::File::from_std);
    let stderr = launched.stderr.take().map(tokio::fs::File::from_std);
    Ok(SandboxedChild {
        stdin: stdin.map(|file| Box::pin(file) as PluginStdin),
        stdout: stdout.map(|file| Box::pin(file) as PluginStdout),
        stderr: stderr.map(|file| Box::pin(file) as PluginStdout),
        controller: PlatformController {
            launched: Some(launched),
        },
    })
}

#[cfg(target_os = "windows")]
fn ensure_directory_access(
    profile: &rappct::AppContainerProfile,
    path: &Path,
    access: rappct::acl::AccessMask,
) -> std::io::Result<()> {
    use rappct::acl::{grant_to_package, ResourcePath};
    // 检查和授权整段放在按路径的 ACL 锁里：运行时目录也会被 Skill 脚本沙盒并发授予 / 撤销。
    let _acl = crate::security::sandbox::windows_acl::PathAclLock::acquire(path);
    // “是否已授权”只能以目标目录当前 DACL 为准，**不允许**任何以路径为键的
    // 缓存（旧实现的 marker 文件）：插件重装/升级会原地重建目录，ACE 随旧
    // 目录一起消失而缓存仍然命中，Worker 从此被锁死在“读不到入口文件”的
    // 秒退循环里（2026-08-03 perf-monitor 重装后 232 风暴的根因）。DACL
    // 检查是单次系统调用，命中即跳过，重建后自动重新授权。
    if directory_grants_access(path, &profile.sid, access.0)? {
        return Ok(());
    }
    // 只对目标目录本身授权，**绝不**沿祖先目录向上补遍历 ACE：AppContainer
    // 令牌默认保留 SeChangeNotifyPrivilege（绕过遍历检查），中间目录的 ACL
    // 不参与最终访问判定。曾经的祖先授权会对 `C:\Users\<user>` 这类目录调
    // `SetNamedSecurityInfoW`，Windows 随即向整棵子树重新传播继承 ACE——用户
    // 主目录动辄百万文件，一次授权就是数十分钟的全盘 ACL 改写，还把插件
    // SID 的 ACE 撒进用户所有个人目录（2026-08-03 宿主假死事故的根因）。
    grant_to_package(
        ResourcePath::Directory(path.to_path_buf()),
        &profile.sid,
        access,
    )
    .map_err(io_other)?;
    Ok(())
}

/// 读取目录 DACL，判断是否已存在覆盖 `required` 权限的 AppContainer SID
/// 允许型 ACE。返回 `false` 表示需要（重新）授权。
#[cfg(target_os = "windows")]
fn directory_grants_access(
    path: &Path,
    sid: &rappct::sid::AppContainerSid,
    required: u32,
) -> std::io::Result<bool> {
    use ::windows::core::PCWSTR;
    use ::windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL};
    use ::windows::Win32::Security::Authorization::{
        ConvertStringSidToSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use ::windows::Win32::Security::{
        EqualSid, GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, PSID,
    };
    use std::os::windows::ffi::OsStrExt;

    /// `ACCESS_ALLOWED_ACE_TYPE`（winnt.h）。
    const ACE_TYPE_ACCESS_ALLOWED: u8 = 0;

    struct LocalGuard(*mut core::ffi::c_void);
    impl Drop for LocalGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(Some(HLOCAL(self.0)));
                }
            }
        }
    }

    let path_w: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let sid_w: Vec<u16> = sid
        .as_string()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let mut target_sid = PSID::default();
        ConvertStringSidToSidW(PCWSTR(sid_w.as_ptr()), &mut target_sid)
            .map_err(|error| std::io::Error::other(format!("ConvertStringSidToSidW: {error}")))?;
        let _sid_guard = LocalGuard(target_sid.0);
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut security_descriptor = ::windows::Win32::Security::PSECURITY_DESCRIPTOR::default();
        let status = GetNamedSecurityInfoW(
            PCWSTR(path_w.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut dacl),
            None,
            &mut security_descriptor,
        );
        if status != ERROR_SUCCESS {
            return Err(std::io::Error::other(format!(
                "GetNamedSecurityInfoW({}) failed: {status:?}",
                path.display()
            )));
        }
        let _descriptor_guard = LocalGuard(security_descriptor.0);
        if dacl.is_null() {
            // NULL DACL 语义为不设防（所有主体全量访问）。
            return Ok(true);
        }
        for index in 0..(*dacl).AceCount {
            let mut ace_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
            if GetAce(dacl, u32::from(index), &mut ace_ptr).is_err() {
                continue;
            }
            let header = &*(ace_ptr as *const ACE_HEADER);
            if header.AceType != ACE_TYPE_ACCESS_ALLOWED {
                continue;
            }
            let ace = &*(ace_ptr as *const ACCESS_ALLOWED_ACE);
            let ace_sid = PSID(std::ptr::addr_of!(ace.SidStart) as *mut core::ffi::c_void);
            if EqualSid(ace_sid, target_sid).is_ok() && (ace.Mask & required) == required {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// 按 PID 非阻塞探测 AppContainer 子进程是否已退出。
///
/// rappct 的 `LaunchedIo` 只暴露消费型 `wait(self)`，进程句柄本身是
/// `pub(crate)`，所以这里按 PID 再开一个只带 SYNCHRONIZE 权限的句柄做零超时
/// 等待。PID 复用不是问题：`LaunchedIo` 仍持有原进程句柄，内核在该句柄关闭前
/// 不会回收这个 PID。
#[cfg(target_os = "windows")]
pub(super) fn process_has_exited(pid: u32) -> std::io::Result<bool> {
    use ::windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use ::windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, false, pid)
            .map_err(|error| std::io::Error::other(format!("OpenProcess({pid}): {error}")))?;
        let signaled = WaitForSingleObject(handle, 0) == WAIT_OBJECT_0;
        let _ = CloseHandle(handle);
        Ok(signaled)
    }
}

#[cfg(target_os = "windows")]
pub(super) fn io_other(error: impl std::error::Error) -> std::io::Error {
    // 展开完整错误链：rappct 把 `GetLastError` 放在 `source()` 里，只格式化
    // 外层的话诊断信息只剩 "extended startup with AC/LPAC" 这类提示语。
    let mut text = error.to_string();
    let mut cursor = error.source();
    while let Some(inner) = cursor {
        text.push_str(": ");
        text.push_str(&inner.to_string());
        cursor = inner.source();
    }
    std::io::Error::other(text)
}
