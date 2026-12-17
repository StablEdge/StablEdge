#[cfg(windows)]
fn main() {
    if let Err(error) = run() {
        eprintln!("stabledge-wfp-helper: {error}");
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn run() -> Result<(), stabledge_wfp_helper::HelperError> {
    use std::fs::OpenOptions;
    use std::thread::sleep;
    use std::time::{Duration, Instant};

    let mut args = std::env::args_os().skip(1);
    match args.next().as_deref() {
        Some(value) if value == std::ffi::OsStr::new("--service") => {
            if args.next().is_some() {
                return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
            }
            return stabledge_wfp_helper::service::run_dispatcher();
        }
        Some(value) if value == std::ffi::OsStr::new("--install-service") => {
            if args.next().is_some() {
                return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
            }
            return stabledge_wfp_helper::service::install();
        }
        Some(value) if value == std::ffi::OsStr::new("--uninstall-service") => {
            if args.next().is_some() {
                return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
            }
            return stabledge_wfp_helper::service::uninstall();
        }
        Some(value) if value == std::ffi::OsStr::new("--repair-service") => {
            if args.next().is_some() {
                return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
            }
            return stabledge_wfp_helper::service::repair();
        }
        Some(value) if value == std::ffi::OsStr::new("--foreground-lease") => {}
        _ => return Err(stabledge_wfp_helper::HelperError::InvalidRequest),
    }
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--pipe")) {
        return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
    }
    let pipe = args
        .next()
        .ok_or(stabledge_wfp_helper::HelperError::InvalidRequest)?;
    if args.next().is_some()
        || !pipe
            .to_string_lossy()
            .starts_with(r"\\.\pipe\stabledge-wfp-")
    {
        return Err(stabledge_wfp_helper::HelperError::InvalidRequest);
    }

    let deadline = Instant::now() + Duration::from_secs(15);
    let stream = loop {
        match OpenOptions::new().read(true).write(true).open(&pipe) {
            Ok(stream) => break stream,
            Err(error) if Instant::now() < deadline => {
                let _ = error;
                sleep(Duration::from_millis(50));
            }
            Err(error) => return Err(error.into()),
        }
    };
    stabledge_wfp_helper::serve_foreground(stream)
}

#[cfg(not(windows))]
fn main() {
    eprintln!("stabledge-wfp-helper is only available on Windows");
    std::process::exit(1);
}
