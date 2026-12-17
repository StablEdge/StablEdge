//! 转写客户端的单次调用：能力声明（本机缓存 60 秒）、提交、查询、取消。重试与轮询编排在
//! [`super::flow`]。团队版连 DAB（登录租约），Me 经 sidecar 管道交给 MH 组件。

use super::api::AsrApi;
use super::constants::{
    CAPABILITY_CACHE_TTL, LEASE_MINIMUM_TTL_SECS, POLL_FIRST_DELAY, POLL_INTERVAL_MAX,
    POLL_INTERVAL_MIN, POLL_INTERVAL_STEP, QUEUE_FULL_DEFAULT_BACKOFF, QUEUE_FULL_MAX_BACKOFF,
    REQUEST_TIMEOUT,
};
use super::errors::{from_http_reply, from_lease_error, AsrError, AsrErrorKind};
use super::parse;
use super::request_parts::{body_length, encode_segment, submit_options, upload_timeout};
use super::transport::{
    AsrMultipart, AsrReply, AsrRequest, AsrTransport, AsrUpload, ReqwestAsrTransport,
};
use super::types::{upload_format, AsrCancelOutcome, AsrCapability, AsrSubmit, AsrTaskStatus};
use super::wire;
use crate::credentials::LeaseRequest;
use crate::state::AppState;
use reqwest::Method;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 轮询与退避节奏；生产用常量，测试换成零等待。
#[derive(Debug, Clone, Copy)]
pub(crate) struct AsrTiming {
    pub first_delay: Duration,
    pub interval_min: Duration,
    pub interval_step: Duration,
    pub interval_max: Duration,
    pub queue_full_backoff: Duration,
    pub queue_full_max_backoff: Duration,
}

impl Default for AsrTiming {
    fn default() -> Self {
        Self {
            first_delay: POLL_FIRST_DELAY,
            interval_min: POLL_INTERVAL_MIN,
            interval_step: POLL_INTERVAL_STEP,
            interval_max: POLL_INTERVAL_MAX,
            queue_full_backoff: QUEUE_FULL_DEFAULT_BACKOFF,
            queue_full_max_backoff: QUEUE_FULL_MAX_BACKOFF,
        }
    }
}

struct CachedCapability {
    scope: String,
    fetched_at: Instant,
    capability: AsrCapability,
}

/// 进程内的能力声明缓存，按「用户 + 企业」分条，切账号或切企业自然各用各的。
static CAPABILITY_CACHE: Mutex<Vec<CachedCapability>> = Mutex::new(Vec::new());

pub struct AsrClient<T: AsrTransport = Box<dyn AsrTransport>> {
    transport: T,
    scope: String,
    api: AsrApi,
    /// 本地核心的用量用途头取值（调用来源）；DAB 不带。
    usage_purpose: Option<String>,
    pub(crate) timing: AsrTiming,
}

impl AsrClient {
    /// 按当前形态建客户端。租约 / 核心地址在每次转写前现取，不跨转写复用。
    pub async fn from_host() -> Result<Self, AsrError> {
        let state = crate::host::try_app_state()
            .ok_or_else(|| AsrError::new(AsrErrorKind::Unavailable, "宿主尚未就绪"))?;
        Self::from_state(state).await
    }

    pub async fn from_state(state: &AppState) -> Result<Self, AsrError> {
        if crate::flavor::caps::LOCAL_MODEL_CORE {
            return Self::from_core();
        }
        let lease = state
            .credential_broker
            .ensure_lease(LeaseRequest {
                minimum_ttl_secs: Some(LEASE_MINIMUM_TTL_SECS),
                ..Default::default()
            })
            .await
            .map_err(|error| from_lease_error(&error))?;
        let transport: Box<dyn AsrTransport> = Box::new(ReqwestAsrTransport::new(&lease)?);
        let scope = format!("{}:{}", lease.user_uuid, lease.company_uuid);
        Ok(Self::with_transport(transport, scope))
    }

    /// 本地核心：本机身份，没有企业与租约，经 sidecar 管道交给 MH 组件（对齐稿 v0.1 §9.2）。
    /// 缓存按组件初始化代数分条，组件重新初始化后不沿用旧声明。
    #[cfg(feature = "me")]
    fn from_core() -> Result<Self, AsrError> {
        let generation = crate::me_core::ready_generation()
            .ok_or_else(|| AsrError::new(AsrErrorKind::Unavailable, "本地模型核心尚未就绪"))?;
        let transport: Box<dyn AsrTransport> = Box::new(super::pipe_transport::PipeAsrTransport);
        let scope = format!("{}:{generation}", super::constants::CORE_CACHE_SCOPE);
        Ok(Self::with_transport(transport, scope).for_api(AsrApi::Core))
    }

    #[cfg(not(feature = "me"))]
    fn from_core() -> Result<Self, AsrError> {
        Err(AsrError::new(
            AsrErrorKind::Unavailable,
            "本地模型核心尚未就绪",
        ))
    }
}

impl<T: AsrTransport> AsrClient<T> {
    pub fn with_transport(transport: T, scope: impl Into<String>) -> Self {
        Self {
            transport,
            scope: scope.into(),
            api: AsrApi::Dab,
            usage_purpose: None,
            timing: AsrTiming::default(),
        }
    }

    #[cfg_attr(not(feature = "me"), allow(dead_code))]
    pub(crate) fn for_api(mut self, api: AsrApi) -> Self {
        self.api = api;
        self
    }

    /// 调用来源（听写、转写工具），本地核心据此记用量归属。
    pub fn with_usage_source(mut self, source: &str) -> Self {
        self.usage_purpose = self.api.usage_purpose(source);
        self
    }

    #[cfg(test)]
    pub(crate) fn transport(&self) -> &T {
        &self.transport
    }

    async fn send(&self, request: AsrRequest) -> Result<AsrReply, AsrError> {
        let reply = self.transport.send(request).await?;
        if (wire::HTTP_SUCCESS_MIN..=wire::HTTP_SUCCESS_MAX).contains(&reply.status) {
            Ok(reply)
        } else {
            Err(from_http_reply(
                reply.status,
                &reply.body,
                reply.retry_after,
            ))
        }
    }

    fn small(method: Method, path: String) -> AsrRequest {
        AsrRequest {
            method,
            path,
            query: Vec::new(),
            headers: Vec::new(),
            upload: None,
            timeout: REQUEST_TIMEOUT,
        }
    }

    /// 能力声明。`force` 为 true 时跳过本机缓存（如服务端说模型不存在之后）。
    pub async fn capability(&self, force: bool) -> Result<AsrCapability, AsrError> {
        if !force {
            if let Some(cached) = self.cached_capability() {
                return Ok(cached);
            }
        }
        let path = self.api.capability_path();
        let reply = self.send(Self::small(Method::GET, path)).await?;
        let capability = parse::capability(&reply.body)?;
        if let Ok(mut cache) = CAPABILITY_CACHE.lock() {
            // 顺手丢掉过期条目，缓存不会随切换账号无限增长。
            cache.retain(|entry| {
                entry.scope != self.scope && entry.fetched_at.elapsed() < CAPABILITY_CACHE_TTL
            });
            cache.push(CachedCapability {
                scope: self.scope.clone(),
                fetched_at: Instant::now(),
                capability: capability.clone(),
            });
        }
        Ok(capability)
    }

    fn cached_capability(&self) -> Option<AsrCapability> {
        let cache = CAPABILITY_CACHE.lock().ok()?;
        cache
            .iter()
            .find(|entry| entry.scope == self.scope)
            .filter(|entry| entry.fetched_at.elapsed() < CAPABILITY_CACHE_TTL)
            .map(|entry| entry.capability.clone())
    }

    /// 提交一次（不重试）。服务端收完整个文件才回执，所以超时按体积放宽。
    pub async fn submit(&self, request: &AsrSubmit) -> Result<String, AsrError> {
        let (filename, content_type) = upload_format(&request.filename)?;
        let length = body_length(&request.body).await?;
        if length == 0 {
            return Err(AsrError::new(AsrErrorKind::AudioEmpty, "音频为空"));
        }
        let options = submit_options(request);
        let (query, multipart) = match self.api {
            AsrApi::Dab => {
                let mut query = vec![
                    (wire::QUERY_FILENAME, filename),
                    (wire::QUERY_MODE, request.mode.as_wire().to_string()),
                ];
                query.extend(options);
                (query, None)
            }
            AsrApi::Core => {
                let multipart = AsrMultipart {
                    file_field: wire::CORE_FIELD_AUDIO,
                    filename,
                    fields: options,
                };
                (Vec::new(), Some(multipart))
            }
        };
        let headers = self
            .usage_purpose
            .iter()
            .map(|purpose| (wire::HEADER_USAGE_PURPOSE, purpose.clone()))
            .collect();
        let call = AsrRequest {
            method: Method::POST,
            path: self.api.submit_path(request.mode),
            query,
            headers,
            upload: Some(AsrUpload {
                body: request.body.clone(),
                content_type,
                length,
                multipart,
            }),
            timeout: upload_timeout(length),
        };
        let reply = self.send(call).await?;
        let expected = self.api.submit_status();
        if reply.status != expected {
            return Err(AsrError::new(
                AsrErrorKind::Protocol,
                format!("提交回执状态应为 {expected}，实际 {}", reply.status),
            ));
        }
        tracing::info!(target: "asr_client", bytes = length, mode = request.mode.as_wire(), "asr task submitted");
        parse::accepted_task_id(&reply.body)
    }

    pub async fn poll(&self, task_id: &str) -> Result<AsrTaskStatus, AsrError> {
        let path = self.api.task_path(&encode_segment(task_id));
        let reply = self.send(Self::small(Method::GET, path)).await?;
        parse::task(&reply.body)
    }

    /// 取消只在排队中有效；服务端已开始识别时返回 400，这里报成 `AlreadyProcessing`。
    pub async fn cancel(&self, task_id: &str) -> Result<AsrCancelOutcome, AsrError> {
        let path = self.api.cancel_path(&encode_segment(task_id));
        match self.send(Self::small(Method::POST, path)).await {
            Ok(_) => Ok(AsrCancelOutcome::Cancelled),
            Err(error) if error.http_status == Some(wire::HTTP_BAD_REQUEST) => {
                Ok(AsrCancelOutcome::AlreadyProcessing)
            }
            Err(error) => Err(error),
        }
    }
}
