//! 渠道回路：把 Connector 送上来的入站消息跑成一轮 agent，再把回复发回渠道。
//!
//! ```text
//! inbound 帧 → admit（去重 + 匿名身份） → 会话绑在专注对话上？（是：转过去，见 [`super::focus_relay`]）
//!            → thread 绑定 → `!` 命令？
//!            → 是：宿主直接执行并回执（见 [`super::cli`]，不起 agent）
//!            → 否：headless agent turn
//!            → reserve_outbound（allowlist + 去重） → deliver 帧 → ack 帧
//! ```
//!
//! # thread 绑定
//!
//! thread id 由匿名身份**确定性派生**并带上 provider（`channel:<sha256>` →
//! `channel-<provider>-<sha256>`），同一个渠道对话人永远映射到同一条对话，不需要
//! Host 再建一张映射表。provider 编在 id 里是为了让侧栏能认出这条对话来自哪个渠道
//! 并画对应图标——digest 本身是不可逆的，光看它分不出飞书还是 Telegram。
//!
//! 对话与消息都落 `user.db`：桌面端侧栏能看到远端聊过的对话，上下文也不再随进程消失。
//! 会话绑定了项目时，对话跟着挂到该项目下（普通项目与联调组同一种处理）。
//!
//! # 桌面端存全过程，渠道只发结论
//!
//! 落库的是这一轮真实发生过什么（思考 / 工具调用 / 工具结果 / 最终回复），且**边跑边写**：
//! 远端一轮常跑一分钟以上，只在结束时写一次意味着这段时间桌面端除了转圈什么都没有，事后也
//! 无从复核一次无人值守的远端操作。发回渠道的只有最终文本——过程推到别人的 IM 里既吵，也可能
//! 带出项目路径与文件内容。
//!
//! # 出站幂等键取自入站事件
//!
//! `request_id = reply:<event_id>`（命令回执是 `cmd:<event_id>`）：同一条入站消息无论被
//! 重放多少次（Connector 重连重投、Host 重试），出站账本只会放行一次，不会给对面刷屏。
//! 两个前缀必须分开——否则同一条消息的回执与回复会互相当成重复。
//!
//! # 入站串行处理
//!
//! 帧循环里 `.await` 完一轮才取下一帧：同一个人连发两条不会并发跑两轮把上下文写乱，
//! 代价是多个渠道对话要排队。渠道流量本来就是人的打字速度，先要正确性。
//!
//! # 附件字节走在事件前面
//!
//! Connector 先把下载好的图片 / 文件按分块帧上送，再发那条引用它们的入站事件。字节此刻只在
//! 内存里：**只有这条事件过了 allowlist 且对话已定下来，才会落盘**（见
//! [`super::attachments`]）。名单外的人发图，宿主这边是零字节写入。
//!
//! # 模块划分
//!
//! 本文件只管帧循环与有序队列（分流、暂停 / 恢复）。不起 agent 的帧在 [`frames`]，入站
//! 消息的准入与起轮在 [`inbound`]，一轮 agent 与后台唤醒在 [`turn`]。
mod error_reply;
mod frames;
mod inbound;
mod turn;

use super::background_wake::WakeJob;
use super::generated_frame::{ConnectorFrame, ConnectorFrameKind};
use super::service::RunnerControl;
use frames::{handle_ack, handle_attachment, handle_provider_state};
use inbound::handle_inbound;
use tokio::sync::mpsc;
use turn::handle_wake;

/// 起帧分发任务；接收端已被取走（重复调用）时什么都不做。两种宿主共用（见 `host::startup`）。
pub fn spawn() {
    crate::runtime::spawn_background(async move {
        let state = crate::host::app_state();
        let Some(receiver) = state.channel.take_frames().await else {
            return;
        };
        let Some(control) = state.channel.take_runner_control().await else {
            return;
        };
        // 先接管帧流再自启：反过来的话连接器可能在没人收帧的窗口里就投出入站消息。
        super::commands::autostart(state).await;
        pump(receiver, control).await;
    });
}

async fn pump(
    mut receiver: mpsc::UnboundedReceiver<ConnectorFrame>,
    mut control: mpsc::UnboundedReceiver<RunnerControl>,
) {
    // 入站事件必须严格串行（同一个人连发两条不能并发改同一份上下文），但 ACK 绝不能排在
    // 入站回合后面：发文件的一方要等这条 ACK 才知道对面收到了；若仍由同一个循环
    // `.await handle_inbound()`，就会形成「等 ACK 的人等不到、帧循环又在等他」的自锁。真实
    // 表现是飞书 2 秒就收到了图片，这边却固定转满 150 秒，超时后队列里的 ACK 才被读取。
    //
    // 因此主循环只做分流：ACK 立即认领；附件与入站事件进入同一条有序队列，保留
    // “attachment 在 inbound 前”和“所有入站严格按到达顺序”这两个协议约束。
    let (sender, worker) = spawn_ordered_worker();
    let mut ordered_sender = Some(sender);
    let mut ordered_worker = Some(worker);
    loop {
        tokio::select! {
            biased;
            Some(command) = control.recv() => {
                match command {
                    RunnerControl::Pause(done) => {
                        ordered_sender.take();
                        if let Some(worker) = ordered_worker.take() {
                            worker.abort();
                            let _ = worker.await;
                        }
                        // connector 已先停止；这里把主队列里尚未分流的旧账号帧一起丢掉。
                        while receiver.try_recv().is_ok() {}
                        let _ = done.send(());
                    }
                    RunnerControl::Resume => {
                        if ordered_sender.is_none() {
                            let (sender, worker) = spawn_ordered_worker();
                            ordered_sender = Some(sender);
                            ordered_worker = Some(worker);
                        }
                    }
                }
            }
            frame = receiver.recv() => {
                let Some(frame) = frame else {
                    break;
                };
                // Pause 到 Resume 之间不接受任何帧；理论上 connector 已停，这个判断也挡住
                // 异常晚到的 stdout 数据。
                let Some(ordered_sender) = ordered_sender.as_ref() else {
                    continue;
                };
                match frame.kind {
                    ConnectorFrameKind::Ack => handle_ack(&frame.payload).await,
                    // 游标走快通道：它记的是"已经收到哪儿了"，排在一轮 agent 后面意味着这段时间
                    // 里崩溃就会重放整批消息。
                    ConnectorFrameKind::State => handle_provider_state(frame.payload).await,
                    // 补拉结果也进有序队列：它必须排在自己统计过的入站帧后面，否则游标可能先于
                    // 消息入列推进（见 [`super::backfill`]）。
                    ConnectorFrameKind::Inbound
                    | ConnectorFrameKind::Attachment
                    | ConnectorFrameKind::Backfill => {
                        if ordered_sender.send(OrderedJob::Frame(frame)).is_err() {
                            tracing::warn!("channel ordered frame worker stopped");
                            break;
                        }
                    }
                    ConnectorFrameKind::Status => {}
                }
            }
        }
    }
    ordered_sender.take();
    if let Some(worker) = ordered_worker {
        let _ = worker.await;
    }
}

/// 有序队列里的一件事：连接器送上来的帧，或宿主为后台子代理结论排的一次唤醒。
///
/// 唤醒与入站消息排同一条队：两者都会给同一条对话跑一轮，并发跑会把上下文写乱。
pub(super) enum OrderedJob {
    Frame(ConnectorFrame),
    Wake(Box<WakeJob>),
}

/// 看守只持弱引用：队列的生命周期归帧循环管，Pause / 退出时它关掉队列，看守不能把它续命。
type WakeQueue = mpsc::WeakUnboundedSender<OrderedJob>;

fn spawn_ordered_worker() -> (
    mpsc::UnboundedSender<OrderedJob>,
    tokio::task::JoinHandle<()>,
) {
    let (sender, mut receiver) = mpsc::unbounded_channel::<OrderedJob>();
    let queue = sender.downgrade();
    let worker = tokio::spawn(async move {
        while let Some(job) = receiver.recv().await {
            match job {
                OrderedJob::Frame(frame) => match frame.kind {
                    ConnectorFrameKind::Inbound => handle_inbound(&queue, frame.payload).await,
                    ConnectorFrameKind::Attachment => handle_attachment(frame.payload).await,
                    ConnectorFrameKind::Backfill => {
                        let state = crate::host::app_state();
                        super::backfill::resolve_frame(&state.channel, frame.payload).await
                    }
                    // 主循环只会把这三类送进来；保留穷举以防协议新增类型后误走慢通道。
                    ConnectorFrameKind::Ack
                    | ConnectorFrameKind::Status
                    | ConnectorFrameKind::State => {}
                },
                OrderedJob::Wake(job) => handle_wake(&queue, *job).await,
            }
        }
    });
    (sender, worker)
}

#[cfg(test)]
#[path = "runner/tests.rs"]
mod tests;
