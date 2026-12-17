"""Create a signed .seplugin through the Host Security Gateway."""

from __future__ import annotations

import json

from pydantic import BaseModel, Field

from app.config import config
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.plugins.pack_contracts import PluginPackRequest
from app.primitives.tools import BaseTool
from app.security_proxy import RustSecurityProxy


class PluginPackToolInput(BaseModel):
    action_name: str = Field(
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.",
    )
    source_dir: str = Field(
        description="Absolute source directory containing plugin.json and payload/.",
    )
    output_path: str = Field(
        description="Absolute destination file path ending in .seplugin.",
    )


class PluginPackTool(BaseTool):
    name: str = PLUGIN_PACK_TOOL_NAME
    description: str = (
        "Validate, sign, and package a StablEdge plugin source directory through the Host. "
        "The Host enforces workspace scope, protected-product directories, manifest rules, "
        "closed file hashes, and local Publisher signing. Returns package and public identity."
    )
    args_schema: type[BaseModel] = PluginPackToolInput

    def _run(self, action_name: str, source_dir: str, output_path: str) -> str:
        return "Error: plugin_pack requires asynchronous execution."

    async def _arun(self, action_name: str, source_dir: str, output_path: str) -> str:
        del action_name
        proxy = RustSecurityProxy(config.rust_security_url)
        result = await proxy.plugin_pack(PluginPackRequest(source_dir=source_dir, output_path=output_path))
        return json.dumps(result.model_dump(mode="json"), ensure_ascii=False)


ALL_PLUGIN_PACK_TOOLS = [PluginPackTool()]
