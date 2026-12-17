# governance-v1

## Quota settlement

`quota-settlement.schema.json` 是 AgentBackend → Agent Sidecar → Rust Host 的权威扣量
结果摘要。Sidecar 只校验并原样中继，Host 必须核对 `request_id` 后才能写入本地 ledger。

状态组合固定为：

- `reserved`：必须有 `reservation_id`，`actual_units/error_code` 为 null；
- `committed`：必须有 `reservation_id` 与正整数 `actual_units`，`error_code` 为 null；
- `released`：必须有 `reservation_id`，`actual_units/error_code` 为 null；
- `failed`：必须有 `error_code`，`actual_units` 为 null。

Schema 的字段类型由 codegen 对齐 Rust/Python；上述跨字段组合由 Rust 与 Python
消费边界二次严格校验。流正常结束、断开或取消都不得自行推断 settlement。
