const COMMANDS: &[&str] = &[
    "webdav",
    "share_file",
    "take_shared",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
