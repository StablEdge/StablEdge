"""Shared server-selected pricing context validation for text protocols."""

from typing import Any

from pydantic import BaseModel, model_validator


class PricingContextRequestBase(BaseModel):
    @model_validator(mode="before")
    @classmethod
    def reject_user_pricing_overrides(cls, value: Any) -> Any:
        if isinstance(value, dict):
            forbidden = {"band_id", "context_tier_id"}.intersection(value)
            if forbidden:
                field = sorted(forbidden)[0]
                raise ValueError(f"{field} is selected automatically and cannot be provided")
        return value


__all__ = ["PricingContextRequestBase"]
