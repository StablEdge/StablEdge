//! 测试用日志捕获（crate 内公用）：与 callsite interest 缓存的时序无关。
//!
//! 线程级 subscriber（`set_default` / `with_default`）在并行测试里不可靠：别的线程第一次注册某个
//! callsite 时拿的是旧 dispatcher 快照，算出 never 后可能在本测试 `rebuild_interest_cache` 之后才写回，
//! 本测试就一行都收不到。这里改为进程内只装一次的全局 subscriber：INFO 及以上的 callsite 一律
//! `Interest::always()`（低于 INFO 回 `sometimes`，不替别的测试做决定），事件只写进**当前线程已开启**
//! 的缓冲区，没开启的线程直接丢弃。作用域内的 dispatcher（其它测试的 `with_default`）仍然优先。
//!
//! 为什么确定（按 tracing-core 0.1.36 的实现核对）：
//! - 装好之后才首次注册的 callsite：全局 dispatcher 一直留在登记表里（它的 Registrar 不会失效）。
//!   注册时要么持读锁遍历登记表，要么登记表里只有它一个、各线程的默认都回落到它；多个 subscriber
//!   的 interest 不一致时合并成 sometimes。所以 INFO 及以上至少是 sometimes，不会是 never。
//!   sometimes 时宏按当前线程的默认 dispatcher 调 `enabled`，捕获线程没有作用域 dispatcher，就是本 subscriber。
//! - 装之前已注册、可能被缓存成 never 的（别的测试先打过同一条日志）：`set_global_default` 先走
//!   `Dispatch::new`，它在登记表写锁下对所有已注册的 callsite 重算 interest，本 subscriber 参与合并，
//!   INFO 及以上不再是 never。
//! - 唯一剩下的窗口：别的线程首次注册同一 callsite 恰好与 install 重叠——走登记表只有一个
//!   dispatcher 时的无锁路径，在全局就绪前算出 never，又在上面的重算之后才写回。只有在进程内那一次
//!   install 完成前就已开始的注册会这样；install 完成后才开始的注册和重算都不会算出 never。
//!   夹具若能在被测代码跑起来之前先调 [`install`]（`Once` 保证其它调用方等它装完），这个窗口也不存在。
//!
//! 低于 INFO 的日志（11-23 加 [`capture_at`]）：这类 callsite 本 subscriber 回 `sometimes`，参与合并后也不会
//! 是 never，宏每次都按当前线程的默认 dispatcher 调 `enabled`；只有**本线程**按该级别开了缓冲才放行，
//! 别的线程照旧丢弃，不替别的测试做决定。上面关于 never 的论证对它同样成立。
//!
//! cargo test 里没有别的全局初始化：唯一的 `init_host_logging()` 只在应用启动链
//! （`app_lifecycle` 的 `startup_steps::execute_live`）里调用，测试不走这条路。

use std::cell::RefCell;
use std::fmt::{self, Write as _};
use std::sync::Once;
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::subscriber::Interest;
use tracing::{Event, Level, Metadata, Subscriber};

/// 捕获的最低级别：被测的诊断日志都是 INFO 及以上（INFO / WARN / ERROR）。
const CAPTURE_LEVEL: Level = Level::INFO;
const MESSAGE_FIELD: &str = "message";
/// 本 subscriber 不跟踪 span，统一返回同一个 id。
const SPAN_ID: u64 = 1;

/// 本线程开启的缓冲：收集到哪一级为止，以及已收到的行。
struct Buffer {
    level: Level,
    lines: Vec<String>,
}

thread_local! {
    static BUFFER: RefCell<Option<Buffer>> = const { RefCell::new(None) };
}

static INSTALL: Once = Once::new();

struct ThreadCapture;

fn capturable(metadata: &Metadata<'_>) -> bool {
    *metadata.level() <= CAPTURE_LEVEL
}

/// 本线程有没有按不低于 `metadata` 的级别开着缓冲。
fn wanted_here(metadata: &Metadata<'_>) -> bool {
    BUFFER
        .try_with(|buffer| {
            buffer
                .borrow()
                .as_ref()
                .is_some_and(|b| *metadata.level() <= b.level)
        })
        .unwrap_or(false)
}

impl Subscriber for ThreadCapture {
    fn register_callsite(&self, metadata: &'static Metadata<'static>) -> Interest {
        if capturable(metadata) {
            Interest::always()
        } else {
            Interest::sometimes()
        }
    }

    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        capturable(metadata) || wanted_here(metadata)
    }

    fn new_span(&self, _span: &Attributes<'_>) -> Id {
        Id::from_u64(SPAN_ID)
    }

    fn record(&self, _span: &Id, _values: &Record<'_>) {}

    fn record_follows_from(&self, _span: &Id, _follows: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let _ = BUFFER.try_with(|buffer| {
            if let Some(b) = buffer.borrow_mut().as_mut() {
                if *event.metadata().level() <= b.level {
                    b.lines.push(format_event(event));
                }
            }
        });
    }

    fn enter(&self, _span: &Id) {}

    fn exit(&self, _span: &Id) {}
}

/// `LEVEL target: message k=v ...`，与 fmt 输出的关键片段一致，断言只用 `contains`。
fn format_event(event: &Event<'_>) -> String {
    let metadata = event.metadata();
    let mut visitor = LineVisitor::default();
    event.record(&mut visitor);
    format!(
        "{} {}: {}{}",
        metadata.level(),
        metadata.target(),
        visitor.message,
        visitor.fields
    )
}

#[derive(Default)]
struct LineVisitor {
    message: String,
    fields: String,
}

impl Visit for LineVisitor {
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == MESSAGE_FIELD {
            self.message.push_str(value);
        } else {
            let _ = write!(self.fields, " {}={}", field.name(), value);
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        if field.name() == MESSAGE_FIELD {
            let _ = write!(self.message, "{value:?}");
        } else {
            let _ = write!(self.fields, " {}={:?}", field.name(), value);
        }
    }
}

/// 装全局捕获 subscriber（只装一次）。
pub fn install() {
    INSTALL.call_once(|| {
        tracing::subscriber::set_global_default(ThreadCapture)
            .expect("cargo test 里不应有别的全局 tracing subscriber");
    });
}

/// 在当前线程开启缓冲、执行 `f`、取出这段时间本线程打出的日志（按行拼接）。
/// 被测日志必须在当前线程同步打出；异步代码放进 current_thread 运行时的 `block_on` 里跑。
pub fn capture<T>(f: impl FnOnce() -> T) -> (T, String) {
    capture_at(CAPTURE_LEVEL, f)
}

/// 同 [`capture`]，但收集到 `level` 为止（如 `Level::DEBUG`）；只影响当前线程。
pub fn capture_at<T>(level: Level, f: impl FnOnce() -> T) -> (T, String) {
    install();
    BUFFER.with(|buffer| {
        *buffer.borrow_mut() = Some(Buffer {
            level,
            lines: Vec::new(),
        });
    });
    let value = f();
    let lines = BUFFER.with(|buffer| buffer.borrow_mut().take().map(|b| b.lines));
    (value, lines.unwrap_or_default().join("\n"))
}
