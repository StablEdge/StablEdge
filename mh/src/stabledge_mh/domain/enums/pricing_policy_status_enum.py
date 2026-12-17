"""Lifecycle values for an LLM pricing policy."""

from enum import Enum


class PricingPolicyStatusEnum(str, Enum):
    ACTIVE = "active"
    INACTIVE = "inactive"
    DRAFT = "draft"
