use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};

use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

pub async fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let path = path.to_path_buf();
    let bytes = bytes.to_vec();

    tokio::task::spawn_blocking(move || atomic_write_blocking(&path, &bytes))
        .await
        .map_err(|error| format!("Atomic write task failed: {error}"))?
}

pub(crate) fn atomic_write_blocking(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Atomic write target has no parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Could not create data directory: {error}"))?;

    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Atomic write target has an invalid file name.".to_string())?;
    let temporary_path = parent.join(format!(".{file_name}.{}.tmp", Uuid::new_v4().simple()));

    let result = write_and_replace(&temporary_path, path, bytes);
    if result.is_err() {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

fn write_and_replace(
    temporary_path: &Path,
    target_path: &Path,
    bytes: &[u8],
) -> Result<(), String> {
    let mut temporary_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temporary_path)
        .map_err(|error| format!("Could not create temporary data file: {error}"))?;
    temporary_file
        .write_all(bytes)
        .map_err(|error| format!("Could not write temporary data file: {error}"))?;
    temporary_file
        .sync_all()
        .map_err(|error| format!("Could not flush temporary data file: {error}"))?;
    drop(temporary_file);

    atomic_replace_file_blocking(temporary_path, target_path)
}

pub(crate) fn atomic_replace_file_blocking(source: &Path, target: &Path) -> Result<(), String> {
    let source = wide_path(source);
    let target = wide_path(target);
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        return Err(format!(
            "Could not atomically replace data file: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

fn wide_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_existing_file_without_leaving_temporary_files() {
        let directory = std::env::temp_dir().join(format!(
            "skillzvault-atomic-write-test-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&directory).expect("test directory");
        let path = directory.join("state.json");
        fs::write(&path, b"old").expect("old state");

        atomic_write_blocking(&path, b"new").expect("atomic write");

        assert_eq!(fs::read(&path).expect("new state"), b"new");
        assert_eq!(
            fs::read_dir(&directory)
                .expect("directory entries")
                .filter_map(Result::ok)
                .count(),
            1
        );

        fs::remove_file(path).expect("remove state");
        fs::remove_dir(directory).expect("remove test directory");
    }
}
