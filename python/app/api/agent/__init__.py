"""Sidecar agent 路由域。

| 子模块                | 职责                                                           |
|---------------------- |--------------------------------------------------------------- |
| `contracts`           | 7 个 Pydantic DTO（请求 / 响应字段固定，是 wire shape 锚点）  |
| `cancel_state`        | SSE 常量 + pending/completed LRU + cancel/loopback 守卫       |
| `deps`                | engine / graph / base_tools 单例与 on_registry_reload 注册    |
| `message_builder`     | history → LangChain messages、图片压缩、tool message pairing  |
| `stream_routes`       | POST /stream + SSE 事件生成                                   |
| `thread_routes`       | POST /cancel、POST /cancel-subagent、GET /usage/{thread_id}    |
| `hitl_routes`         | POST /tool-approval、POST /answer-question                    |
| `worker_routes`       | POST /workers/poll、/workers/claim、/workers/settle（后台子代理）、/workers/steer、/workers/message（用户对话） |
| `steer_routes`        | POST /steer（主对话运行中插话：投递 / 查询已注入）               |
| `midround_routes`     | POST /midround-deliveries（宿主断流 / 停止后查本条流已注入的轮中送达，补写用） |
| `router`              | 聚合 APIRouter，由 `main.py` 挂到 `/api/v1/agent`             |
"""
