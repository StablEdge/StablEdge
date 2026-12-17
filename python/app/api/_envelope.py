"""Shared request / response envelopes for `/api/v1/*` sidecar routes.

P1-5 Phase 3 引入：原路由大量返回"裸 dict"——`{"success": True, "data": ...}`
/ `{"success": False, "error": "..."}`——导致 OpenAPI 只能推出宽泛
`additional_properties: object`，前端无法用 `openapi-typescript` 生成有用的
body / response 类型。本模块把"成功 / 失败"两种信封统一为 Pydantic 模型，
每条路由通过 `ApiEnvelope(TData)` 或专用 Response 模型显式声明 wire shape，
满足 `docs/工程化落地标准.md §2.3` 对 HTTP 契约稳定性的约束，并保证
`src/generated/sidecar.ts` 的字段精度不退化成 `any`。

设计纪律：
- 成功分支字段始终是 `success: true` + `data: TData`。前端生成类型侧可据此
  判别 discriminated union。
- 失败分支字段始终保留 `success: false` + `error: str`。P5 起可附加
  `code` / `retryable` 可选字段；旧消费面只读 `error` 仍兼容。
- `ApiEnvelope(T)` 构造器返回 `ApiSuccess[T] | ApiError` 的 `Union`——
  **刻意不附加** Pydantic `Field(discriminator="success")`：
  Pydantic 的 boolean discriminator 会把 OpenAPI `mapping` 的键按字符串
  序列化成 `"True"` / `"False"`，导致 `openapi-typescript` 生成的 TS
  类型把 `success` 错当成字符串字面量 `"True"` / `"False"`——这会与
  运行时真实 JSON（boolean `true` / `false`）不匹配，前端既有的
  `if (!json.success) throw ...` 判定会在编译期直接爆红。
  去掉 `discriminator=` 之后，Pydantic 仍按 `Literal[True/False]` 的
  const 约束做字段级校验（`anyOf` 路径下仍可正常反序列化 + 校验），
  `openapi-typescript` 则把 `success` 生成成 `true` / `false` 的
  boolean 字面量，前端直接用 `if (resp.success)` 就能 narrow 成功分支。

为什么用工厂函数而不是 `Annotated[Union[...], ...]` 全局别名：
Python 的 `Annotated` **本身不支持 `[T]` 取参**——写成 `ApiEnvelope =
Annotated[Union[ApiSuccess[T], ApiError], Field(...)]; ApiEnvelope[int]`
会抛 `TypeError: ... is not a generic class`（Python/typing 限制）。用
工厂函数显式在调用时绑定类型参数，是 Pydantic 官方文档推荐的做法。
"""

from __future__ import annotations

from typing import Any, Generic, Literal, TypeVar

from pydantic import BaseModel

TData = TypeVar("TData")


class ApiSuccess(BaseModel, Generic[TData]):
    """成功响应信封。`data` 为路由真实业务载荷。"""

    success: Literal[True] = True
    data: TData


class ApiError(BaseModel):
    """失败响应信封。`error` 为给人看的错误文本。"""

    success: Literal[False] = False
    error: str
    code: str | None = None
    retryable: bool | None = None


def ApiEnvelope(data_type: Any) -> Any:
    """构造不带 discriminator 的泛型响应信封联合。

    用法：
    ```python
    @router.get("/foo", response_model=ApiEnvelope(FooResponse))
    async def get_foo() -> ApiSuccess[FooResponse] | ApiError:
        ...
    ```

    返回值是 `Union[ApiSuccess[TData], ApiError]`——Pydantic 依然按
    `Literal[True/False]` 做 const 校验，OpenAPI 则得到一个 `anyOf`
    联合；`openapi-typescript` 把 `success` 转成 `true` / `false`
    的 boolean 字面量，前端用普通 `if (resp.success)` 就能做判别。
    """
    return ApiSuccess[data_type] | ApiError


def ok(data: TData) -> ApiSuccess[TData]:
    """构造成功信封。"""
    return ApiSuccess[TData](data=data)


def err(message: str, code: str | None = None, retryable: bool | None = None) -> ApiError:
    """构造失败信封。"""
    return ApiError(error=message, code=code, retryable=retryable)
