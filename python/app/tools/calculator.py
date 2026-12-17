"""Calculator tool — safe math expression evaluation."""

from __future__ import annotations

import math

from app.primitives.tools import tool

_SAFE_NS = {
    "__builtins__": {},
    "abs": abs,
    "round": round,
    "min": min,
    "max": max,
    "int": int,
    "float": float,
    "pow": pow,
    "sum": sum,
    "len": len,
    **{name: getattr(math, name) for name in dir(math) if not name.startswith("_")},
}


@tool
async def calculator(expression: str) -> str:
    """Evaluate a mathematical expression safely. Supports basic arithmetic and math functions (sin, cos, sqrt, log, etc.).

    Args:
        expression: A Python math expression, e.g. "sqrt(2) * 3 + pi"
    """
    try:
        result = eval(expression, _SAFE_NS, {})  # noqa: S307
        return str(result)
    except Exception as e:
        return f"Error evaluating expression: {e}"


ALL_CALCULATOR_TOOLS = [calculator]
