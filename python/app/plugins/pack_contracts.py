"""Plugin packing wire contracts shared by the Agent tool and Security Gateway proxy."""

from __future__ import annotations

from pydantic import BaseModel, Field


class PluginPackRequest(BaseModel):
    source_dir: str = Field(description="Absolute plugin source directory containing plugin.json.")
    output_path: str = Field(description="Absolute destination path ending in .seplugin.")


class PluginPackResult(BaseModel):
    package_path: str
    plugin_id: str
    version: str
    package_sha256: str
