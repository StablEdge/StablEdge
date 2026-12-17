# inbox/views（占位）

协作收件箱的界面层，**0.4.6 再做**（私聊 / 群聊列表、悬浮 IM 窗内容等）。0.4.5 这里不放任何组件。

分层约定：

- `core/`：来源无关的类型与纯函数（SourceKind、Speaker、InboxItem、thread_key、`inbox:changed` 守卫），不 import 任何来源模块；
- `adapters/`：各来源到 core 的映射，0.4.5 只有 `share.ts`（colleague-share）；
- `views/`：只依赖 core（和 adapters 产出的 InboxItem），不直接读来源协议。
