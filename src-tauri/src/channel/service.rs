use super::ack_waiters::{AckWaiters, DeliveryOutcome};
use super::attachments::{AttachmentInbox, CompleteAttachment};
use super::backfill::BackfillWaiters;
use super::config::{ChannelConfig, ConnectorProvider};
use super::delivery_notice::{DeliveryNotices, DeliveryTarget};
use super::gateway::{InboundGateway, MappedIdentity};
use super::generated_attachment::ChannelAttachmentChunk;
use super::generated_backfill_result::ChannelBackfillResult;
use super::generated_frame::ConnectorFrame;
use super::generated_inbound::ChannelInboundEvent;
use super::generated_outbound::ChannelOutboundRequest;
use super::lifecycle::ConnectorLifecycle;
use super::outbox::DeliveryLedger;
use super::pairing::{PairingLedger, PendingPeer};
use super::peer_route::{PeerRoute, RouteLedger};
use super::provider_state::ProviderStateStore;
use super::wechat_login::WechatLoginSession;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, Mutex};

pub(super) enum RunnerControl {
    Pause(oneshot::Sender<()>),
    Resume,
}

pub struct ChannelService {
    pub lifecycle: ConnectorLifecycle,
    inbound: Mutex<InboundGateway>,
    outbox: Mutex<DeliveryLedger>,
    pairing: Mutex<PairingLedger>,
    /// 入站附件装配台：分块先攒在这里，只有会话获准后才落盘。
    attachments: Mutex<AttachmentInbox>,
    /// 对话 → 会话路由；agent 在轮次中间主动发文件时靠它找回"发给谁"。
    routes: Mutex<RouteLedger>,
    /// 谁在等某条投递的真实结果（见 [`super::ack_waiters`]）。
    acks: Mutex<AckWaiters>,
    /// 谁在等某次补拉的结果（见 [`super::backfill`]）。
    backfills: Mutex<BackfillWaiters>,
    /// 哪些失败要提示到桌面端（见 [`super::delivery_notice`]）。
    notices: Mutex<DeliveryNotices>,
    /// provider 自己的续传游标，宿主保管（见 [`super::provider_state`]）。
    provider_state: Mutex<ProviderStateStore>,
    /// 正在进行的微信扫码会话；轮询有状态，必须活在两次命令之间。
    wechat_login: Mutex<Option<WechatLoginSession>>,
    /// Connector 帧接收端；由 setup 阶段的分发任务取走一次（`Option` 即"已接管"标记）。
    frames: Mutex<Option<mpsc::UnboundedReceiver<ConnectorFrame>>>,
    runner_control: mpsc::UnboundedSender<RunnerControl>,
    runner_control_rx: Mutex<Option<mpsc::UnboundedReceiver<RunnerControl>>>,
    runner_started: AtomicBool,
}

impl ChannelService {
    pub fn new(
        resource_dir: PathBuf,
        account_scope: Arc<crate::state::AccountScope>,
        enabled: bool,
    ) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let (runner_control, runner_control_rx) = mpsc::unbounded_channel();
        Self {
            lifecycle: ConnectorLifecycle::new(resource_dir, enabled, tx),
            inbound: Mutex::new(InboundGateway::default()),
            outbox: Mutex::new(DeliveryLedger::default()),
            pairing: Mutex::new(PairingLedger::default()),
            attachments: Mutex::new(AttachmentInbox::default()),
            routes: Mutex::new(RouteLedger::default()),
            acks: Mutex::new(AckWaiters::default()),
            backfills: Mutex::new(BackfillWaiters::default()),
            notices: Mutex::new(DeliveryNotices::default()),
            provider_state: Mutex::new(ProviderStateStore::load(account_scope)),
            wechat_login: Mutex::new(None),
            frames: Mutex::new(Some(rx)),
            runner_control,
            runner_control_rx: Mutex::new(Some(runner_control_rx)),
            runner_started: AtomicBool::new(false),
        }
    }

    /// 账号切换的 teardown 半程：先停掉 connector，再中止正在处理的 runner 并丢弃
    /// 已排队的旧账号帧，最后清空所有仅属于当前账号的内存账本。
    pub async fn teardown_account_scope(&self) {
        let _ = self.lifecycle.stop().await;
        if self.runner_started.load(Ordering::Acquire) {
            let (done_tx, done_rx) = oneshot::channel();
            if self
                .runner_control
                .send(RunnerControl::Pause(done_tx))
                .is_ok()
            {
                let _ = done_rx.await;
            }
        }
        *self.inbound.lock().await = InboundGateway::default();
        *self.outbox.lock().await = DeliveryLedger::default();
        self.pairing.lock().await.clear();
        *self.attachments.lock().await = AttachmentInbox::default();
        *self.routes.lock().await = RouteLedger::default();
        *self.acks.lock().await = AckWaiters::default();
        *self.backfills.lock().await = BackfillWaiters::default();
        *self.notices.lock().await = DeliveryNotices::default();
        self.provider_state.lock().await.clear_in_memory();
        *self.wechat_login.lock().await = None;
    }

    /// `AccountScope::replace` 之后的 rebind 半程：从新 `user_root` 载入游标，再允许
    /// runner 接收新 connector 的帧。
    pub async fn rebind_account_scope(&self) {
        self.provider_state.lock().await.rebind();
        if self.runner_started.load(Ordering::Acquire) {
            let _ = self.runner_control.send(RunnerControl::Resume);
        }
    }

    /// 这个账号上次收到哪儿了；启动帧靠它续传。
    pub async fn provider_cursor(&self, provider: &str, account_id: &str) -> Option<String> {
        self.provider_state
            .lock()
            .await
            .cursor(provider, account_id)
            .map(str::to_owned)
    }

    /// 连接器报上来的新游标；返回它是否真的前进了（没前进就不落盘）。
    pub async fn remember_provider_cursor(
        &self,
        provider: &str,
        account_id: &str,
        cursor: &str,
    ) -> bool {
        self.provider_state
            .lock()
            .await
            .remember(provider, account_id, cursor)
    }

    /// 删号时一并清掉进度。
    pub async fn forget_provider_cursor(&self, provider: &str, account_id: &str) {
        self.provider_state
            .lock()
            .await
            .forget(provider, account_id);
    }

    /// 微信扫码会话的独占访问；`None` 表示当前没有进行中的扫码。
    pub async fn wechat_login(&self) -> tokio::sync::MutexGuard<'_, Option<WechatLoginSession>> {
        self.wechat_login.lock().await
    }

    /// 取走帧接收端；重复调用返回 `None`，保证只有一个分发任务在跑。
    pub async fn take_frames(&self) -> Option<mpsc::UnboundedReceiver<ConnectorFrame>> {
        self.frames.lock().await.take()
    }

    pub(super) async fn take_runner_control(
        &self,
    ) -> Option<mpsc::UnboundedReceiver<RunnerControl>> {
        let receiver = self.runner_control_rx.lock().await.take();
        if receiver.is_some() {
            self.runner_started.store(true, Ordering::Release);
        }
        receiver
    }

    pub async fn admit_inbound(
        &self,
        event: &ChannelInboundEvent,
    ) -> Result<MappedIdentity, &'static str> {
        self.inbound.lock().await.admit(event)
    }

    /// 记一次"名单外的人来敲门"，供设置页列出待批准会话；返回是否首次出现。
    pub async fn record_pending_peer(&self, event: &ChannelInboundEvent) -> bool {
        self.pairing.lock().await.record(event)
    }

    pub async fn pending_peers(&self) -> Vec<PendingPeer> {
        self.pairing.lock().await.list()
    }

    /// 用户放行 / 忽略后清掉条目；`peer_id` 为空表示清空该账号。
    pub async fn forget_pending_peer(&self, account_id: &str, peer_id: &str) {
        self.pairing.lock().await.forget(account_id, peer_id);
    }

    /// 收一块入站附件字节。
    pub async fn accept_attachment(
        &self,
        chunk: &ChannelAttachmentChunk,
    ) -> Result<(), &'static str> {
        let now = chrono::Utc::now().timestamp_millis();
        self.attachments.lock().await.accept(chunk, now)
    }

    /// 取走这条入站事件引用的、已装配完整的附件。
    pub async fn take_attachments(&self, ids: &[String]) -> Vec<CompleteAttachment> {
        self.attachments.lock().await.take(ids)
    }

    /// 丢掉这些附件的字节（入站被拒 / 落盘失败时用）。
    pub async fn discard_attachments(&self, ids: &[String]) {
        self.attachments.lock().await.discard(ids);
    }

    /// 记下这条对话当前的会话路由（入站获准、对话定下来之后）；长期有效的那部分同时落盘，
    /// 重启后主动发送还找得到人（见 [`super::provider_state`]）。
    pub async fn remember_route(&self, thread_id: &str, route: PeerRoute) {
        let now = chrono::Utc::now().timestamp_millis();
        self.provider_state.lock().await.remember_peer(
            ConnectorProvider::from(route.provider).slug(),
            &route.account_id,
            &route.peer,
            &route.reply_target,
        );
        self.routes.lock().await.remember(thread_id, route, now);
    }

    /// 开始等这条投递的结果；必须在发出投递**之前**调用，否则 ack 可能先到。
    pub async fn watch_delivery(
        &self,
        delivery_id: &str,
    ) -> tokio::sync::oneshot::Receiver<DeliveryOutcome> {
        self.acks.lock().await.watch(delivery_id)
    }

    /// 把 ack 帧的结果交给等待者；返回是否真有人在等（没人等就丢弃，回复链路即如此）。
    /// 所有 ack 必经此处，白名单里的失败码顺带提示到桌面端。
    pub async fn resolve_delivery(&self, delivery_id: &str, outcome: DeliveryOutcome) -> bool {
        let code = outcome.error_code.as_deref();
        super::delivery_notice::emit_if_any(self.notices.lock().await.settle(delivery_id, code));
        self.acks.lock().await.resolve(delivery_id, outcome)
    }

    /// 开始等这次补拉的结果；必须在写控制帧**之前**登记。
    pub async fn watch_backfill(
        &self,
        request_id: &str,
    ) -> oneshot::Receiver<ChannelBackfillResult> {
        self.backfills.lock().await.watch(request_id)
    }

    pub async fn resolve_backfill(&self, result: ChannelBackfillResult) -> bool {
        self.backfills.lock().await.resolve(result)
    }

    pub async fn forget_backfill(&self, request_id: &str) {
        self.backfills.lock().await.forget(request_id);
    }

    /// 不再等这条投递（超时后清账）。
    pub async fn forget_delivery(&self, delivery_id: &str) {
        self.acks.lock().await.forget(delivery_id);
    }

    /// 这条对话对面是谁；没有活跃路由即发不出东西。
    pub async fn peer_route(&self, thread_id: &str) -> Option<PeerRoute> {
        self.routes.lock().await.lookup(thread_id)
    }

    /// 某个会话最近一次入站的路由；任务主动投递用。本次启动后没来过消息时，退回落盘的长期
    /// 句柄——没有的渠道（微信）仍是 `None`，即"要等对方先说话"。
    pub async fn latest_peer_route(
        &self,
        provider: super::generated_outbound::ChannelProvider,
        account_id: &str,
        peer_id: &str,
    ) -> Option<PeerRoute> {
        let recent = self
            .routes
            .lock()
            .await
            .latest_for_peer(provider, account_id, peer_id);
        if recent.is_some() {
            return recent;
        }
        let handle = self.provider_state.lock().await.peer(
            ConnectorProvider::from(provider).slug(),
            account_id,
            peer_id,
        )?;
        Some(PeerRoute {
            provider,
            account_id: account_id.to_owned(),
            peer: handle.peer,
            reply_target: handle.reply_target,
        })
    }

    pub async fn reserve_outbound(
        &self,
        config: &ChannelConfig,
        request: &ChannelOutboundRequest,
    ) -> Result<(), &'static str> {
        super::policy::authorize_outbound(config, request)?;
        self.outbox.lock().await.reserve(request)?;
        if let Some(peer_id) = DeliveryTarget::peer_worth_tracking(request) {
            let routes = self.routes.lock().await;
            let thread = routes.thread_for_peer(request.provider, &request.account_id, peer_id);
            let target = DeliveryTarget::of(request, thread);
            self.notices
                .lock()
                .await
                .track(&request.delivery_id, target);
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "service/tests.rs"]
mod tests;
