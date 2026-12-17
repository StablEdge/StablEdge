"""本地模型核心（StablEdge Me）推理适配。

租约 `auth_context_id == "me-local"` 时，sidecar 不连 DAB，直接调本机核心的标准接口：

| 子模块      | 职责                                                              |
|------------ |------------------------------------------------------------------ |
| `constants` | 路径、请求头、SSE 帧名、usage 字段映射、错误码                    |
| `request`   | DAB 形状 payload → `/v1/messages` 请求体 + 用量归属头             |
| `response`  | 非流式 Anthropic 响应 → DAB 形状（`choices[0].message`）          |
| `sse`       | Anthropic SSE → sidecar 内部事件（delta / thinking / done / error）|
| `errors`    | `retryable` 兜底推断、本机令牌失效、核心内部已重试标记            |
| `runs`      | 与 `proxy.stream` 同签名的四个推理入口                            |
| `routing`   | 按租约选 DAB / 核心入口；旁路调用（标题、提交信息等）的统一 post  |
| `catalog`   | `/v1/llm/public-models` → DAB `/models` 目录形状（前端同一份解析）|
"""
