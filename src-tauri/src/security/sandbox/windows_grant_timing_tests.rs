//! 首次铺授权的实测计时探针（`#[ignore]`，手动跑，不进 CI）。造树脚本先在 `%TEMP%` 下造一棵与用户主目录
//! 同等规模的树，路径设到 `STABLEDGE_GRANT_PROBE_ROOT`；本用例只碰这棵树，不碰真目录：
//!
//! 1. 首次铺授权：走生产入口 `ensure`，照 Sidecar 的做法反复调用（每次最多等 `PREPARE_WAIT`）直到
//!    `Complete`，打印对象数、总耗时、每秒对象数。
//! 2. 取消后续铺：按登记撤干净，再铺，处理到首次对象数的一半时 `cancel_and_wait`，打印从发出取消到任务
//!    停下的耗时；登记应保持 `Pending`；再走 `ensure` 续铺到 `Complete`，打印续铺耗时。
//! 3. 按登记整树撤（`revoke_workspace`，与移除工作区同一入口），打印撤销耗时，然后**全量**遍历整棵树
//!    （不跟联接 / 符号链接，与铺授权同口径），断言没有一个对象还带本 SID 的 ACE、没有读不到 DACL 的对象。
//!
//! - 根目录：`STABLEDGE_GRANT_PROBE_ROOT` 没设、打不开、不在 `%TEMP%` 下都直接 panic（不 skip）。
//! - 身份：`WorkspaceIdentity::resolve` 得到与生产相同的固定 profile 名，SID 用 `derive_sid_from_name`
//!   从名字派生，与 `AppContainerProfile::ensure` 得到的相同；不在系统里注册 profile（建 profile 不碰
//!   ACL，不影响计时），撤销时删 profile 对不存在的名字只记日志。
//! - 登记、残留标记放测试自己的临时数据根（`tempfile`，用完删掉），不碰 `%APPDATA%` 与真实工作区；
//!   中途 panic 时 `Guard` 也会按登记把树撤干净。
//! - 心跳（三个铺授权阶段都记）：调用方所在的 current_thread 运行时上一个任务、另一个系统线程，各自每
//!   100ms 记一次，打印最大间隔。运行时心跳和调用方共用一个线程，`ensure` 只要在调用线程上卡住，
//!   它就会停摆，所以它的最大间隔就是调用方被阻塞的上限；系统线程心跳作对照（机器本身的调度抖动）。
//!
//! 运行（不需要管理员）：
//! `$env:STABLEDGE_GRANT_PROBE_ROOT="$env:TEMP\grant-probe"; cargo test --lib windows_grant_timing_probe -- --ignored --nocapture`

use super::timing_support::*;
use super::*;
use crate::security::sandbox::windows_acl_image::write_aces;
use crate::security::sandbox::windows_grant_cleanup::revoke_workspace;
use crate::security::sandbox::windows_grant_store::GrantState;

#[tokio::test]
#[ignore = "timing probe: needs STABLEDGE_GRANT_PROBE_ROOT (a large tree under %TEMP%); run manually with --nocapture"]
async fn windows_grant_timing_probe() {
    let root = probe_root();
    let data = tempfile::tempdir().expect("临时数据根");
    let identity = WorkspaceIdentity::resolve(&root).expect("固定身份");
    let sid = rappct::derive_sid_from_name(&identity.profile_name)
        .expect("由 profile 名派生 SID")
        .as_string()
        .to_owned();
    let probe = Probe {
        identity,
        sid,
        context: DetachContext::new(data.path().to_path_buf(), write_aces),
    };
    let _guard = Guard(&probe);
    let digest = probe.identity.digest.clone();
    let sid_bin = sid_bytes(&probe.sid).expect("SID 应可解析");
    println!(
        "[probe] 根 {}，profile {}，临时数据根 {}",
        root.display(),
        probe.identity.profile_name,
        data.path().display()
    );
    let (walked, leftover) = revoke_leftovers(&probe.identity.path, &sid_bin);
    println!("[probe] 预清理：遍历 {walked} 个对象，撤掉上次探针残留 {leftover} 处");

    // 1. 首次铺授权。
    let first = measured(&digest, drive(&probe, false)).await;
    assert_eq!(probe.state(), Some(GrantState::Complete));
    let objects = first.processed().unwrap_or(walked);
    print_grant("首次铺授权", objects, &first);

    // 2. 撤干净 → 铺到一半取消 → 续铺。
    let started = Instant::now();
    assert_eq!(revoke_workspace(&probe.context, &root), DONE);
    assert_eq!(probe.state(), None);
    println!(
        "[probe] 重新撤干净：{:.1}s",
        started.elapsed().as_secs_f64()
    );
    let target = objects * CANCEL_AT_NUMERATOR / CANCEL_AT_DENOMINATOR;
    let cancel = measured(&digest, cancel_midway(&probe, target)).await;
    assert_eq!(
        probe.state(),
        Some(GrantState::Pending),
        "取消后登记应为 Pending"
    );
    println!(
        "[probe] 取消：处理到 {}/{objects} 个对象时发出取消，{}ms 后任务停下，{}ms 后 cancel_and_wait 返回（它每 {}ms 查一次）；心跳最大间隔：调用方运行时 {}ms，系统线程 {}ms",
        cancel.value.at,
        cancel.value.stopped.as_millis(),
        cancel.value.returned.as_millis(),
        POLL_INTERVAL.as_millis(),
        cancel.runtime_gap.as_millis(),
        cancel.thread_gap.as_millis(),
    );
    wait_until_detached(&digest).await;
    let resumed = measured(&digest, drive(&probe, true)).await;
    assert_eq!(probe.state(), Some(GrantState::Complete));
    print_grant(
        "续铺到 Complete",
        resumed.processed().unwrap_or(objects),
        &resumed,
    );

    // 3. 按登记整树撤，再全量核对。
    let started = Instant::now();
    assert_eq!(revoke_workspace(&probe.context, &root), DONE);
    let revoke_elapsed = started.elapsed();
    assert_eq!(probe.state(), None, "撤干净后登记应已删除");
    println!(
        "[probe] 按登记整树撤：{:.1}s，{:.0} 个/秒",
        revoke_elapsed.as_secs_f64(),
        per_second(objects, revoke_elapsed)
    );
    let started = Instant::now();
    let checked = scan(&root, &sid_bin);
    println!(
        "[probe] 全量核对：{} 个对象（{:.1}s），残留 {}，读不到 DACL {}",
        checked.objects,
        started.elapsed().as_secs_f64(),
        checked.leftovers,
        checked.unreadable
    );
    assert_eq!(checked.unreadable, 0, "有对象读不到 DACL，无法确认撤干净");
    assert_eq!(
        checked.leftovers, 0,
        "仍有本 SID 的 ACE，样本：{:?}",
        checked.samples
    );
}
