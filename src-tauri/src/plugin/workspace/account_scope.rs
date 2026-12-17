use super::PluginWorkspaceService;

impl PluginWorkspaceService {
    /// Invalidates all workspace and preview capabilities before an account switch.
    ///
    /// This clears signed asset sessions and unfinished in-memory blob uploads, then
    /// asks the host to close every currently rendered plugin surface.
    pub fn clear_sessions(&self) {
        if let Ok(mut sessions) = self.sessions.write() {
            sessions.clear();
        }
        if let Ok(mut uploads) = self.uploads.write() {
            uploads.clear();
        }
        let _ = self.request_close();
    }
}
