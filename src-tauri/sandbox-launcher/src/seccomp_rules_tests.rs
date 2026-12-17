use super::*;

fn cond(arg: u8, op: SeccompCmpOp, value: u64) -> SeccompRule {
    SeccompRule::new(vec![SeccompCondition::new(
        arg,
        SeccompCmpArgLen::Dword,
        op,
        value,
    )
    .expect("条件合法")])
    .expect("规则合法")
}

fn eperm() -> RuleMap {
    eperm_rules(NetPolicy::Deny).expect("规则表应能构造")
}

#[test]
fn clone3_gets_enosys_unconditionally() {
    let map = enosys_rules().expect("规则表应能构造");
    assert_eq!(map.len(), 1);
    assert_eq!(map.get(&libc::SYS_clone3), Some(&Vec::new()));
}

#[test]
fn key_syscalls_are_denied_unconditionally() {
    let map = eperm();
    let required = [
        libc::SYS_ptrace,
        libc::SYS_process_vm_readv,
        libc::SYS_process_vm_writev,
        libc::SYS_kcmp,
        libc::SYS_pidfd_getfd,
        libc::SYS_mount,
        libc::SYS_umount2,
        libc::SYS_pivot_root,
        libc::SYS_chroot,
        libc::SYS_move_mount,
        libc::SYS_open_tree,
        SYS_OPEN_TREE_ATTR,
        libc::SYS_fsopen,
        libc::SYS_fsconfig,
        libc::SYS_fsmount,
        libc::SYS_fspick,
        libc::SYS_mount_setattr,
        libc::SYS_unshare,
        libc::SYS_setns,
        libc::SYS_bpf,
        libc::SYS_perf_event_open,
        libc::SYS_userfaultfd,
        libc::SYS_keyctl,
        libc::SYS_add_key,
        libc::SYS_request_key,
        libc::SYS_kexec_load,
        libc::SYS_kexec_file_load,
        libc::SYS_init_module,
        libc::SYS_finit_module,
        libc::SYS_delete_module,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_io_uring_register,
        libc::SYS_swapon,
        libc::SYS_swapoff,
        libc::SYS_reboot,
        libc::SYS_acct,
        libc::SYS_quotactl,
        libc::SYS_quotactl_fd,
        libc::SYS_iopl,
        libc::SYS_ioperm,
        libc::SYS_settimeofday,
        libc::SYS_clock_settime,
        libc::SYS_clock_adjtime,
        libc::SYS_adjtimex,
        libc::SYS_open_by_handle_at,
        libc::SYS_name_to_handle_at,
        libc::SYS_syslog,
        libc::SYS_uselib,
        libc::SYS_modify_ldt,
    ];
    assert_eq!(required.len(), 50);
    assert_eq!(UNCONDITIONAL_EPERM.len(), required.len());
    for nr in required {
        assert_eq!(map.get(&nr), Some(&Vec::new()), "调用号 {nr} 应无条件拒绝");
    }
}

#[test]
fn page_moving_calls_are_denied_only_for_other_processes() {
    // 不在无条件名单里：进程号为 0（调用者自己）要放行，只有一条「第 0 个参数不等于 0」的规则。
    let map = eperm();
    assert_eq!(CROSS_PROCESS_PAGE_CALLS.len(), 2);
    for (name, nr) in CROSS_PROCESS_PAGE_CALLS {
        let expected = vec![cond(0, SeccompCmpOp::Ne, 0)];
        assert_eq!(map.get(nr), Some(&expected), "{name}");
    }
}

#[test]
fn x86_64_numbers_are_as_expected() {
    // 抽查几个调用号，防止误用了其他架构的常量。
    assert_eq!(libc::SYS_clone, 56);
    assert_eq!(libc::SYS_clone3, 435);
    assert_eq!(libc::SYS_ioctl, 16);
    assert_eq!(libc::SYS_socket, 41);
    assert_eq!(libc::SYS_ptrace, 101);
    assert_eq!(libc::SYS_unshare, 272);
    assert_eq!(libc::SYS_io_uring_setup, 425);
    assert_eq!(libc::SYS_socketpair, 53);
    assert_eq!(libc::SYS_personality, 135);
    assert_eq!(libc::SYS_modify_ldt, 154);
    assert_eq!(libc::SYS_pidfd_getfd, 438);
}

#[test]
fn clone_has_one_rule_per_namespace_flag() {
    let map = eperm();
    let rules = map.get(&libc::SYS_clone).expect("应有 clone 规则");
    assert_eq!(rules.len(), 7);
    let flags = [
        libc::CLONE_NEWNS,
        libc::CLONE_NEWCGROUP,
        libc::CLONE_NEWUTS,
        libc::CLONE_NEWIPC,
        libc::CLONE_NEWUSER,
        libc::CLONE_NEWPID,
        libc::CLONE_NEWNET,
    ];
    let expected: Vec<SeccompRule> = flags
        .iter()
        .map(|f| {
            let bit = *f as u32 as u64;
            cond(0, SeccompCmpOp::MaskedEq(bit), bit)
        })
        .collect();
    assert_eq!(rules, &expected);
}

#[test]
fn ioctl_blocks_terminal_commands_with_32_bit_compare() {
    // 高 32 位填垃圾能不能绕过，由 seccomp_rules_bpf_tests.rs 按语义检查。
    let map = eperm();
    let rules = map.get(&libc::SYS_ioctl).expect("应有 ioctl 规则");
    assert_eq!(
        rules,
        &vec![
            cond(1, SeccompCmpOp::Eq, 0x5412),
            cond(1, SeccompCmpOp::Eq, 0x541C),
            cond(1, SeccompCmpOp::Eq, 0x5423),
        ]
    );
    assert_eq!((TIOCSTI, TIOCLINUX, TIOCSETD), (0x5412, 0x541C, 0x5423));
}

#[test]
fn personality_is_one_rule_with_two_conditions() {
    // 两个条件必须在同一条规则里（「与」），拆成两条就变成「或」。
    let map = eperm();
    let rules = map
        .get(&libc::SYS_personality)
        .expect("应有 personality 规则");
    let expected = SeccompRule::new(vec![
        SeccompCondition::new(0, SeccompCmpArgLen::Dword, SeccompCmpOp::Ne, 0).expect("条件合法"),
        SeccompCondition::new(0, SeccompCmpArgLen::Dword, SeccompCmpOp::Ne, 0xffff_ffff)
            .expect("条件合法"),
    ])
    .expect("规则合法");
    assert_eq!(rules, &vec![expected]);
    assert_eq!((PERSONALITY_DEFAULT, PERSONALITY_QUERY), (0, 0xffff_ffff));
}

#[test]
fn socket_rejects_everything_but_af_unix() {
    let map = eperm();
    let rules = map.get(&libc::SYS_socket).expect("应有 socket 规则");
    assert_eq!(
        rules,
        &vec![cond(0, SeccompCmpOp::Ne, libc::AF_UNIX as u64)]
    );
}

#[test]
fn socketpair_rejects_everything_but_af_unix() {
    let map = eperm();
    let rules = map
        .get(&libc::SYS_socketpair)
        .expect("应有 socketpair 规则");
    assert_eq!(
        rules,
        &vec![cond(0, SeccompCmpOp::Ne, libc::AF_UNIX as u64)]
    );
}

#[test]
fn allowed_syscalls_are_not_in_any_table() {
    let enosys = enosys_rules().expect("规则表应能构造");
    let eperm = eperm();
    for nr in [
        libc::SYS_prctl,
        libc::SYS_seccomp,
        libc::SYS_landlock_create_ruleset,
        libc::SYS_landlock_add_rule,
        libc::SYS_landlock_restrict_self,
        libc::SYS_execve,
        // 只作用于调用者自己的 NUMA 内存策略，故意不拦（原因见 seccomp_rules.rs）。
        libc::SYS_mbind,
        libc::SYS_set_mempolicy,
        libc::SYS_get_mempolicy,
    ] {
        assert!(!enosys.contains_key(&nr), "{nr} 不应在 ENOSYS 表");
        assert!(!eperm.contains_key(&nr), "{nr} 不应在 EPERM 表");
    }
}

#[test]
fn tables_compile_to_bpf() {
    use seccompiler::{BpfProgram, SeccompAction, SeccompFilter, TargetArch};
    for (map, action) in [
        (
            enosys_rules().expect("ok"),
            SeccompAction::Errno(libc::ENOSYS as u32),
        ),
        (eperm(), SeccompAction::Errno(libc::EPERM as u32)),
    ] {
        let filter = SeccompFilter::new(map, SeccompAction::Allow, action, TargetArch::x86_64)
            .expect("过滤器合法");
        let prog = BpfProgram::try_from(filter).expect("应能编译");
        assert!(!prog.is_empty() && prog.len() < 4096);
    }
}
