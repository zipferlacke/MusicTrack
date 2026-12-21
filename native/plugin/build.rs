const COMMANDS: &[&str] = &[
    "webdav",
    "share_file",
    "take_shared",
    "host_start",
    "host_send",
    "scan_start",
    "scan_stop",
    "client_connect",
    "client_send",
    "bluetooth_stop",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
