fn main() {
    // The page is served by this PC's own server, so it is a remote origin for Tauri: what it may call is listed here
    // and allowed in capabilities/page.json.
    let commands = tauri_build::AppManifest::new().commands(&["player"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("tauri-build");
}
