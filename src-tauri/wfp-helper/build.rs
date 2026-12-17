fn main() {
    #[cfg(windows)]
    {
        let version = env!("CARGO_PKG_VERSION");
        let mut resource = winresource::WindowsResource::new();
        resource
            .set("ProductName", "StablEdge")
            .set("FileDescription", "StablEdge Skill Sandbox Network Helper")
            .set("CompanyName", "StablEdge")
            .set("FileVersion", version)
            .set("ProductVersion", version)
            .set_manifest(
                r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false" />
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>"#,
            );
        resource
            .compile()
            .expect("compile Windows version resource");
    }
}
