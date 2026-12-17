import time

from pydantic import BaseModel, Field


class TreeNode(BaseModel):
    path: str
    name: str
    is_dir: bool
    parent_path: str
    depth: int
    file_type: str = ""
    #: 解码后正文的**字节数**（UTF-8）。历史实现存的是 `len(decoded_str)`
    #: 即字符数，中文文件会比磁盘实际体积小 2/3，UI 上显示成"大小"是错的。
    size: int = 0
    chunk_count: int = 0
    #: epoch 秒。首次入库时间；重复上传同一路径时保留原值（见 `kb_routes.upload`）。
    created_at: float = Field(default_factory=time.time)
    #: epoch 秒。最近一次入库时间。
    updated_at: float = Field(default_factory=time.time)


class ContentChunk(BaseModel):
    chunk_id: str
    file_path: str
    chunk_index: int
    content: str
    start_line: int
    end_line: int
    token_count: int = 0
