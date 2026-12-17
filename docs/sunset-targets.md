# P10 Sunset 清单

> P7-7 PR-W4 单点真源。把 P7-6 PR3 立的 `Sunset target: P10` 注释从
> 散落各文件提升为可审计清单；任何源码注释新增 / 删除 `Sunset target: P10`
> marker 都必须同步本表，由 `scripts/check-structure.ts` 的
> `checkSunsetTargetsListed` 双向 hard fail。
>
> 校验口径：
>
> 1. 源码中的 marker 是 `Sunset target: P10`（大小写敏感、字面量字符串）；
> 2. 凡仓内 `python/app/**` / `src/**` / `src-tauri/src/**` 出现该 marker
>    的文件，其相对路径必须在下方 "路径" 列出现一次（且仅一次）；
> 3. 反之，本表登记的路径源码中必须能扫到至少一处 `Sunset target: P10`
>    marker；登记后注释删除即视为"伪登记"，hard fail。
> 4. 解除 sunset 必须独立 PR：从源码删 marker + 从本表删该行 +
>    `npm run check:structure` 全绿。

## 当前清单

| 路径 | 类型 | 当前用途 | 下线条件 |
|---|---|---|---|
| `python/app/llm/backend_proxy_model.py` | facade | re-export `BackendProxyChatModel` / `current_conversation_id`，让 `engine.py::LLMEngine.get_model` 与 `agent_routes.stream_routes` 的历史 import 无需迁移 | P10 切片完成后所有调用方迁到 `app.llm.proxy.*` 子模块直引。 |