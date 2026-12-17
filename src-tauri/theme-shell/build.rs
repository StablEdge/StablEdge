fn main() {
    // 版本资源让 check-bundle 能核对 DLL 版本和安装包一致；DLL 不需要清单。
    #[cfg(windows)]
    {
        let version = env!("CARGO_PKG_VERSION");
        let mut resource = winresource::WindowsResource::new();
        resource
            .set("ProductName", "StablEdge")
            .set("FileDescription", "StablEdge Theme Shell Extension")
            .set("CompanyName", "StablEdge")
            .set("OriginalFilename", "stabledge_theme_shell.dll")
            .set("FileVersion", version)
            .set("ProductVersion", version);
        resource
            .compile()
            .expect("compile Windows version resource");
    }
}
