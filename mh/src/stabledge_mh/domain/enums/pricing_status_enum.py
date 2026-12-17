"""Operational status for SQL ``pricing`` rows."""

from enum import Enum


class PricingStatusEnum(str, Enum):
    ACTIVE = "active"
    INACTIVE = "inactive"
    DRAFT = "draft"
