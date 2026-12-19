//! 编译并安装三个 seccomp 过滤器。
//!
//! 多个过滤器叠加时，内核对每次调用跑全部过滤器并取最严的结果
//! （KILL > ... > ERRNO > ... > ALLOW），所以三个过滤器各管一件事、互不覆盖。

use seccompiler::{apply_filter, BpfProgram, SeccompAction, SeccompFilter, TargetArch};

use crate::args::NetPolicy;
use crate::error::SbxError;
use crate::seccomp_rules::{enosys_rules, eperm_rules, RuleMap};
use crate::seccomp_x32;

/// 把规则表编译成 BPF：未命中放行，命中执行 `action`。
/// 单元测试（seccomp_rules_bpf_tests.rs）也用它，保证测的就是实际安装的程序。
pub(crate) fn compile(
    rules: RuleMap,
    action: SeccompAction,
    stage: &str,
) -> Result<BpfProgram, SbxError> {
    let filter = SeccompFilter::new(rules, SeccompAction::Allow, action, TargetArch::x86_64)
        .map_err(|e| SbxError::SeccompFailed(format!("{stage} 过滤器构造失败：{e}")))?;
    BpfProgram::try_from(filter)
        .map_err(|e| SbxError::SeccompFailed(format!("{stage} 过滤器编译失败：{e}")))
}

fn install(prog: &BpfProgram, stage: &str) -> Result<(), SbxError> {
    // apply_filter 内部会再设一次 PR_SET_NO_NEW_PRIVS（幂等），然后调用
    // seccomp(SECCOMP_SET_MODE_FILTER, 0, ...)，只作用于当前线程；
    // 启动器是单线程的，execv 之后过滤器随进程一起继承下去。
    apply_filter(prog).map_err(|e| SbxError::SeccompFailed(format!("{stage} 过滤器安装失败：{e}")))
}

/// 先把三个程序全部编译好再依次安装：编译失败时一个都不装，状态更好判断。
pub fn apply(net: NetPolicy) -> Result<(), SbxError> {
    let x32_guard = seccomp_x32::program();
    let enosys = compile(
        enosys_rules()?,
        SeccompAction::Errno(libc::ENOSYS as u32),
        "clone3",
    )?;
    let eperm = compile(
        eperm_rules(net)?,
        SeccompAction::Errno(libc::EPERM as u32),
        "拒绝名单",
    )?;

    install(&x32_guard, "x32 守卫")?;
    install(&enosys, "clone3")?;
    install(&eperm, "拒绝名单")?;
    Ok(())
}
