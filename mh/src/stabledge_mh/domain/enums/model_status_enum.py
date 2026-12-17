# Define model status enum
from enum import Enum


class ModelStatusEnum(str, Enum):
    ACTIVE = "active"
    DISABLED = "disabled"
    INACTIVE = "inactive"
