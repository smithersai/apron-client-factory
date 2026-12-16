    // Allow idle socket polls while waiting for the greeting, without draining credentials.
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let schemes = loop {
        match t.next() {
            Ok(Incoming::Idle) if std::time::Instant::now()<until => continue,
            Ok(Incoming::Notify { method, params }) if method=="server" =>
                break params["auth"].as_array().cloned().unwrap_or_default(),
            _ => {
                emit(Msg::Down("Missing server greeting".into()));
                return;
            }
        }
    };
