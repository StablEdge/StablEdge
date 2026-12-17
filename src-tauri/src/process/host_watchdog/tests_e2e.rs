//! 真起进程的测试：宿主替身被强杀或自己退出后，看门进程把它登记的进程带走。
//!
//! 测试程序不是主程序，不认 [`super::HOST_WATCHDOG_ARG`]。这里让测试程序带着环境变量
//! 再启动一次自己、只跑 [`role_entry`] 这一个用例，由它扮演看门进程或宿主替身；看门
//! 循环、登记协议、连接都是真的，只有「怎么启动看门进程」这一行和正式路径不同。

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};

use super::client::{Client, Link, SendOutcome};
use super::guard;
use super::tests_support::{
    gone, grouped, kill_and_reap, pid_of, read_background_pid, registration_of,
    shell_with_background, sleeper, wait_exit, wait_gone, wait_until, Cleanup, KIND,
    SURVIVE_OBSERVE,
};
use super::Registration;

const ROLE_ENV: &str = "STABLEDGE_TEST_HOST_WATCHDOG_ROLE";
const ROLE_WATCHDOG: &str = "watchdog";
const ROLE_HOST_STAYS: &str = "host-stays";
const ROLE_HOST_EXITS: &str = "host-exits";
const ROLE_TEST_NAME: &str = "process::host_watchdog::tests_e2e::role_entry";
/// 宿主替身用这个前缀报出它启动的子进程和孙进程的进程号。
const REPORT_PREFIX: &str = "HOST_WATCHDOG_TEST_PIDS ";
/// 看门进程不读时，发这么多条之内一定会把套接字缓冲区填满。
const SENDS_TO_FILL_BUFFER: usize = 1_000_000;
/// 远多于宿主清理「已结束登记」的门槛，清理至少会发生几轮。
const SHORT_LIVED_CHILDREN: usize = 400;
const REGISTRATIONS_DURING_BACKOFF: usize = 3;
/// 杀掉看门进程以后要先等它那一端真的关掉：别的测试线程正好在起子进程时，那个子进程在换成
/// 新程序之前会短暂拿着这一端的副本，这一瞬间连接看起来还没断。
const PEER_STILL_OPEN: &str = "看门进程已经被回收，它那一端应当很快关掉";

fn role_command(role: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().expect("test binary path"));
    command
        .args(["--exact", ROLE_TEST_NAME, "--nocapture"])
        .env(ROLE_ENV, role);
    command
}

fn watchdog_role_command() -> Command {
    role_command(ROLE_WATCHDOG)
}

/// 没带环境变量时是空用例；带了就扮演对应的角色，不再返回测试框架。
#[test]
fn role_entry() {
    match std::env::var(ROLE_ENV).as_deref() {
        Ok(ROLE_WATCHDOG) => std::process::exit(guard::run()),
        Ok(ROLE_HOST_STAYS) => host_role(true),
        Ok(ROLE_HOST_EXITS) => host_role(false),
        _ => {}
    }
}

fn host_role(stays: bool) -> ! {
    let mut client = Client::new();
    let mut shell = grouped(shell_with_background(true)).spawn().expect("spawn");
    let grandchild = read_background_pid(&mut shell);
    client.register(registration_of(&shell), KIND, &watchdog_role_command);
    println!("{REPORT_PREFIX}{} {grandchild}", shell.id());
    if stays {
        loop {
            std::thread::park();
        }
    }
    std::process::exit(0)
}

fn spawn_host(role: &str) -> Child {
    role_command(role)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn host stand-in")
}

/// 读出宿主替身报的（子进程号，孙进程号）。
fn read_report(host: &mut Child) -> (i32, i32) {
    let stdout = host.stdout.take().expect("piped stdout");
    for line in BufReader::new(stdout).lines() {
        let line = line.expect("read");
        if let Some(pids) = line.strip_prefix(REPORT_PREFIX) {
            let (child, grandchild) = pids.split_once(' ').expect("two pids");
            return (
                child.parse().expect("child pid"),
                grandchild.parse().expect("grandchild pid"),
            );
        }
    }
    panic!("宿主替身没报出进程号就结束了");
}

#[test]
fn killed_host_takes_child_and_grandchild_with_it() {
    let mut host = spawn_host(ROLE_HOST_STAYS);
    let (child, grandchild) = read_report(&mut host);
    let _cleanup = Cleanup(vec![pid_of(&host), child, grandchild]);

    std::thread::sleep(SURVIVE_OBSERVE);
    assert!(
        !gone(child) && !gone(grandchild),
        "宿主活着时登记过的进程不该被结束"
    );

    // `Child::kill` 发的是 SIGKILL，宿主替身没有机会做任何收尾。
    kill_and_reap(&mut host);
    assert!(wait_gone(child), "宿主被强杀后子进程应被结束");
    assert!(wait_gone(grandchild), "宿主被强杀后孙进程应被结束");
}

#[test]
fn exiting_host_takes_child_and_grandchild_with_it() {
    let mut host = spawn_host(ROLE_HOST_EXITS);
    let (child, grandchild) = read_report(&mut host);
    let _cleanup = Cleanup(vec![pid_of(&host), child, grandchild]);

    assert!(wait_exit(&mut host), "宿主替身应自己退出");
    assert!(wait_gone(child), "宿主退出后子进程应被结束");
    assert!(wait_gone(grandchild), "宿主退出后孙进程应被结束");
}

#[test]
fn restarted_watchdog_protects_earlier_registrations_again() {
    let mut before = grouped(sleeper()).spawn().expect("spawn");
    let mut after = grouped(sleeper()).spawn().expect("spawn");
    let mut finished = Command::new("true").spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&before), pid_of(&after)]);
    // 刚起来就被杀的看门进程正常情况下要过退避期才重起，这里要看的是重起之后的补发。
    let mut client = Client::restarting_at_once();

    client.register(registration_of(&before), KIND, &watchdog_role_command);
    client.register(registration_of(&finished), KIND, &watchdog_role_command);
    finished.wait().expect("reap");
    let link = client.link_mut().expect("link");
    let old_watchdog = link.watchdog_mut().id();
    kill_and_reap(link.watchdog_mut());
    assert!(wait_until(|| link.peer_closed()), "{PEER_STILL_OPEN}");

    client.register(registration_of(&after), KIND, &watchdog_role_command);
    let new_watchdog = client.link_mut().expect("new link").watchdog_mut().id();
    assert_ne!(old_watchdog, new_watchdog);
    assert_eq!(
        client.remembered(),
        [registration_of(&before), registration_of(&after)],
        "补发的应当只有还活着的"
    );
    assert!(
        matches!(before.try_wait(), Ok(None)),
        "看门进程被杀不该连累它登记过的进程"
    );

    // 丢掉客户端就是关掉宿主这一端，和宿主进程没了是一回事。
    drop(client);
    assert!(wait_exit(&mut after), "重起之后登记的进程应被结束");
    assert!(wait_exit(&mut before), "重起之前登记的进程也应被结束");
}

/// 看门进程一启动就退出（比如它自己出错）：按起不来算，不能每登记一个子进程就白起一次。
#[test]
fn watchdog_that_exits_right_after_start_is_not_restarted_per_registration() {
    let mut child = grouped(sleeper()).spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&child)]);
    let registration = registration_of(&child);
    let starts = std::cell::Cell::new(0_usize);
    let exits_at_once = || {
        starts.set(starts.get() + 1);
        Command::new("true")
    };
    let mut client = Client::new();

    client.register(registration, KIND, &exits_at_once);
    // 第一次补发可能赶在它退出之前写进去了，这时连接还留着：等它那一端关掉再往下。
    if let Some(link) = client.link_mut() {
        link.watchdog_mut().wait().expect("reap");
        assert!(wait_until(|| link.peer_closed()), "{PEER_STILL_OPEN}");
    }
    for _ in 0..REGISTRATIONS_DURING_BACKOFF {
        client.register(registration, KIND, &exits_at_once);
    }
    assert!(client.link_mut().is_none(), "退避期内不该有连接");
    assert_eq!(starts.get(), 1, "起来就退出的看门进程不该每次登记都重起");
    kill_and_reap(&mut child);
}

#[test]
fn finished_processes_do_not_pile_up_in_the_host() {
    let mut keeper = grouped(sleeper()).spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&keeper)]);
    let mut client = Client::new();
    client.register(registration_of(&keeper), KIND, &watchdog_role_command);

    for _ in 0..SHORT_LIVED_CHILDREN {
        let mut child = Command::new("true").spawn().expect("spawn");
        client.register(registration_of(&child), KIND, &watchdog_role_command);
        child.wait().expect("reap");
    }
    assert!(
        client.remembered().len() < SHORT_LIVED_CHILDREN / 2,
        "已经结束的登记应当被清掉，现在还记着 {} 条",
        client.remembered().len()
    );
    assert!(
        client.remembered().contains(&registration_of(&keeper)),
        "还活着的登记不能被清掉"
    );

    drop(client);
    assert!(
        wait_exit(&mut keeper),
        "宿主这一端关掉后登记过的进程应被结束"
    );
}

#[test]
fn stalled_watchdog_costs_registrations_but_never_blocks_the_host() {
    // 拿一个从不读输入的进程当看门进程。
    let mut link = Link::start(sleeper()).expect("start");
    let _cleanup = Cleanup(vec![pid_of(link.watchdog_mut())]);
    let registration = Registration::of_process(std::process::id()).expect("self");

    let filled =
        (0..SENDS_TO_FILL_BUFFER).any(|_| !matches!(link.send(&[registration]), SendOutcome::Sent));
    assert!(filled, "缓冲区应当会满");
    assert!(
        matches!(link.send(&[registration]), SendOutcome::Skipped(_)),
        "缓冲区满只丢这一条，连接要留着"
    );

    kill_and_reap(link.watchdog_mut());
    assert!(wait_until(|| link.peer_closed()), "{PEER_STILL_OPEN}");
    assert!(
        matches!(link.send(&[registration]), SendOutcome::Broken(_)),
        "看门进程没了应当能看出来，好重新启动一个"
    );
}
