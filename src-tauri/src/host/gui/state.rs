//! GUI `AppState` 来源：按需从 tauri `manage` 的状态里取。

use super::super::context::HostStateSource;
use crate::state::AppState;
use tauri::{AppHandle, Manager, Runtime};

pub struct GuiState<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> GuiState<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> HostStateSource for GuiState<R> {
    fn state(&self) -> Option<&AppState> {
        self.app.try_state::<AppState>().map(|state| state.inner())
    }
}
