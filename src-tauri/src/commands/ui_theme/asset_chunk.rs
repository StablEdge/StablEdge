//! 资源按块读的返回值：原始字节走 IPC 的二进制通道（前端收到 `ArrayBuffer`），不转 JSON
//! 数组、不转 base64。`tauri::ipc::Response` 本身没有 `specta::Type`，所以包一层自己的类型，
//! 类型描述委托给 `Vec<u8>`（生成的 TS 签名是 `number[]`，前端封装按 `ArrayBuffer` 收，见 P4）。

use specta::datatype::DataType;
use specta::{Generics, Type, TypeCollection};
#[cfg(feature = "gui")]
use tauri::ipc::{InvokeResponseBody, IpcResponse};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeAssetChunk(pub Vec<u8>);

impl IpcResponse for ThemeAssetChunk {
    fn body(self) -> tauri::Result<InvokeResponseBody> {
        Ok(InvokeResponseBody::Raw(self.0))
    }
}

impl Type for ThemeAssetChunk {
    fn inline(type_map: &mut TypeCollection, generics: Generics) -> DataType {
        <Vec<u8> as Type>::inline(type_map, generics)
    }
}
