fn main() {
    println!("cargo:rerun-if-env-changed=SKILLZVAULT_LIBRARY_ARCHIVE");
    let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    let archive = output.join("portable-library.zip");
    if let Some(source) = std::env::var_os("SKILLZVAULT_LIBRARY_ARCHIVE") {
        println!(
            "cargo:rerun-if-changed={}",
            std::path::Path::new(&source).display()
        );
        std::fs::copy(source, &archive).expect("Could not embed the portable library");
    } else {
        std::fs::write(&archive, []).expect("Could not prepare the app-only build");
    }
    tauri_build::build()
}
