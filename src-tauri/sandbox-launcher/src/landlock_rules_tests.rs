use super::*;

#[test]
fn every_rule_set_is_within_handled_access() {
    // 规则里出现没被处理的访问位时 add_rule 会直接报错，这里提前锁住。
    let handled = handled_fs();
    for access in [ro_access(), rx_access(), rw_access()] {
        assert!(handled.contains(access), "{access:?} 超出 {handled:?}");
    }
}

#[test]
fn ro_is_read_only() {
    assert_eq!(ro_access(), AccessFs::ReadFile | AccessFs::ReadDir);
}

#[test]
fn rx_adds_only_execute() {
    assert_eq!(rx_access(), ro_access() | AccessFs::Execute);
}

#[test]
fn rw_never_allows_execute_or_device_nodes() {
    let rw = rw_access();
    assert!(!rw.contains(AccessFs::Execute));
    assert!(!rw.contains(AccessFs::MakeChar));
    assert!(!rw.contains(AccessFs::MakeBlock));
    assert!(!rw.contains(AccessFs::IoctlDev));
}

#[test]
fn rw_contains_expected_write_rights() {
    let rw = rw_access();
    for access in [
        AccessFs::ReadFile,
        AccessFs::ReadDir,
        AccessFs::WriteFile,
        AccessFs::Truncate,
        AccessFs::MakeReg,
        AccessFs::MakeDir,
        AccessFs::MakeSym,
        AccessFs::MakeFifo,
        AccessFs::MakeSock,
        AccessFs::RemoveFile,
        AccessFs::RemoveDir,
        AccessFs::Refer,
    ] {
        assert!(rw.contains(access), "rw 缺少 {access:?}");
    }
}

#[test]
fn no_rule_set_may_connect_to_outside_unix_sockets() {
    // ResolveUnix 只管沙箱外建的路径名 socket，沙箱里自己建的不受限，所以哪一组都不放行：
    // 放行 --rw 会让沙箱里的程序连上宿主放在可写目录里的 socket。
    for access in [ro_access(), rx_access(), rw_access()] {
        assert!(!access.contains(AccessFs::ResolveUnix), "{access:?}");
    }
    // 处理范围里要有这一位，否则不放行也不会被拒。
    assert!(handled_fs().contains(AccessFs::ResolveUnix));
}

#[test]
fn deny_handles_tcp_bind_and_connect() {
    // 纳入处理范围而不放行，才是「拒绝」。
    let handled = handled_net(NetPolicy::Deny);
    assert!(handled.contains(AccessNet::BindTcp));
    assert!(handled.contains(AccessNet::ConnectTcp));
    assert_eq!(handled, AccessNet::from_all(LANDLOCK_ABI));
}

#[test]
fn host_handles_tcp_bind_and_leaves_connect_alone() {
    // 不隔离网络：只纳入 TCP bind（纳入而不放行就是拒绝），连出去不受 Landlock 限制。
    let handled = handled_net(NetPolicy::Host);
    assert!(handled.contains(AccessNet::BindTcp));
    assert!(!handled.contains(AccessNet::ConnectTcp));
    assert_eq!(handled, make_bitflags!(AccessNet::{BindTcp}));
}

#[test]
fn scopes_cover_abstract_sockets_and_signals_whatever_the_net_policy() {
    // scopes() 不接受网络策略作参数，两种策略用的是同一组。不隔离网络时沙箱和宿主共用网络
    // 命名空间，抽象 Unix socket 只剩这一道在挡，所以这两位不能少。
    let all = scopes();
    assert!(all.contains(Scope::AbstractUnixSocket));
    assert!(all.contains(Scope::Signal));
}

#[test]
fn file_targets_drop_directory_only_rights() {
    assert_eq!(
        access_for(ro_access(), false),
        BitFlags::<AccessFs>::from(AccessFs::ReadFile)
    );
    assert_eq!(
        access_for(rx_access(), false),
        AccessFs::ReadFile | AccessFs::Execute
    );
    assert_eq!(
        access_for(rw_access(), false),
        AccessFs::ReadFile | AccessFs::WriteFile | AccessFs::Truncate
    );
}

#[test]
fn directory_targets_keep_all_rights() {
    for access in [ro_access(), rx_access(), rw_access()] {
        assert_eq!(access_for(access, true), access);
    }
}
