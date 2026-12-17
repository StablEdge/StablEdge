"""工具「转换输入」的指纹：与工具类的实现无关（LC 和自研算出来一样），用于判断录制之后工具有没有被改过。

- 参数 schema 是 dict（``McpTool``、受限包装）：取 dict 本身；
- 参数 schema 是手写的 pydantic 模型：取 ``model_json_schema()``；
- 参数模型是从函数签名生成的（模型名等于函数名，LC 与自研都这样命名）：取函数签名文本和 docstring，
  不取生成出来的模型本身——它正是要比对的对象。注解在定义时求值的模块里，``RunnableConfig`` 会以完整模块路径
  写进签名文本，这里统一换成录制时的写法，否则换成自研类后同一个工具的指纹会变；
- 再加上工具的 ``name`` 和 ``description``。
"""

from __future__ import annotations

import hashlib
import inspect
import json
from typing import Any, Final

from pydantic import BaseModel

from app.primitives.config import RunnableConfig

#: 录制黄金样本时（langchain_core 1.7）签名文本里 ``RunnableConfig`` 注解的写法；黄金文件已冻结，只是一段文本。
RECORDED_CONFIG_ANNOTATION: Final = "langchain_core.runnables.config.RunnableConfig"


def _signature_text(function: Any) -> str:
    text = str(inspect.signature(function))
    return text.replace(inspect.formatannotation(RunnableConfig), RECORDED_CONFIG_ANNOTATION)


def _function_of(tool: Any) -> Any:
    return getattr(tool, "coroutine", None) or getattr(tool, "func", None)


def _schema_source(tool: Any) -> Any:
    schema = getattr(tool, "args_schema", None)
    function = _function_of(tool)
    if isinstance(schema, dict) or schema is None:
        return schema
    if isinstance(schema, type) and issubclass(schema, BaseModel):
        if function is not None and schema.__name__ == getattr(function, "__name__", None):
            return {"signature": _signature_text(function), "doc": function.__doc__}
        return schema.model_json_schema()
    return repr(schema)


def tool_fingerprint(tool: Any) -> str:
    payload = {"name": tool.name, "description": tool.description, "schema": _schema_source(tool)}
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=repr)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
