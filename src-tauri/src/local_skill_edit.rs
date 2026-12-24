//! Editing an explicitly selected local instance, without regenerating its metadata.
use super::*;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveLocalSkillRequest {
    #[serde(flatten)]
    location: UserInstalledSkillRequest,
    original_markdown: String,
    markdown: String,
}

#[tauri::command]
pub(super) async fn save_user_installed_skill_markdown(
    app: AppHandle,
    request: SaveLocalSkillRequest,
) -> Result<String, String> {
    let location = request.location;
    let skill_dir = resolve_user_installed_skill_dir(
        &app,
        location.target,
        &location.skill_id,
        location.archived,
        location.source_dir.as_deref(),
    )
    .await?;
    tokio::task::spawn_blocking(move || {
        let markdown = if request.original_markdown.contains("\r\n") {
            request.markdown.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            request.markdown
        };
        save_markdown(&skill_dir, &request.original_markdown, &markdown)?;
        Ok(markdown)
    })
    .await
    .map_err(|error| format!("Could not save local skill: {error}"))?
}

fn save_markdown(skill_dir: &Path, original: &str, replacement: &str) -> Result<(), String> {
    static EDIT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = EDIT_LOCK
        .lock()
        .map_err(|_| "Local skill editor is unavailable.".to_string())?;
    if replacement.trim().is_empty() || replacement.len() as u64 > MAX_SKILL_MARKDOWN_BYTES {
        return Err("SKILL.md must contain text and be at most 2 MB.".into());
    }
    normalized_existing_directory(skill_dir, "local skill folder")?;
    let path = skill_dir.join("SKILL.md");
    // Deny concurrent writers while checking the snapshot.
    // OPEN_REPARSE_POINT ensures a link cannot redirect the file read.
    let mut current = std_fs::OpenOptions::new()
        .read(true)
        .share_mode(4)
        .custom_flags(0x00200000)
        .open(&path)
        .map_err(|error| format!("Could not open SKILL.md for editing: {error}"))?;
    let metadata = current.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file()
        || metadata.file_attributes() & 0x400 != 0
        || metadata.len() > MAX_SKILL_MARKDOWN_BYTES
        || metadata.permissions().readonly()
    {
        return Err("SKILL.md is read-only or unavailable.".into());
    }
    let mut contents = String::new();
    current
        .read_to_string(&mut contents)
        .map_err(|error| error.to_string())?;
    if contents != original {
        return Err("SKILL.md changed outside Skillz Vault. Copy your draft, reopen the file and merge the changes.".into());
    }
    // Windows requires closing the read handle before replacing the file.
    // Only this file changes; failed writes leave the previous file intact.
    drop(current);
    persistence::atomic_write_blocking(&path, replacement.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_preserves_full_document_and_references_and_refuses_stale_drafts() {
        let root = std::env::temp_dir().join(format!("skillzvault-edit-{}", Uuid::new_v4()));
        std_fs::create_dir_all(root.join("references")).unwrap();
        let original = "\u{feff}---\r\nname: Private\r\ncustom: keep\r\n---\r\n# Old\r\n";
        std_fs::write(root.join("SKILL.md"), original).unwrap();
        std_fs::write(root.join("references/keep.txt"), "unchanged").unwrap();
        let replacement = original.replace("# Old", "# New");
        save_markdown(&root, original, &replacement).unwrap();
        assert_eq!(
            std_fs::read_to_string(root.join("SKILL.md")).unwrap(),
            replacement
        );
        assert!(save_markdown(&root, original, "stale draft")
            .unwrap_err()
            .contains("changed outside"));
        assert_eq!(
            std_fs::read_to_string(root.join("SKILL.md")).unwrap(),
            replacement
        );
        assert_eq!(
            std_fs::read_to_string(root.join("references/keep.txt")).unwrap(),
            "unchanged"
        );
        assert!(save_markdown(&root, &replacement, " ").is_err());
        let path = root.join("SKILL.md");
        let original_permissions = std_fs::metadata(&path).unwrap().permissions();
        let mut permissions = original_permissions.clone();
        permissions.set_readonly(true);
        std_fs::set_permissions(&path, permissions).unwrap();
        assert!(save_markdown(&root, &replacement, "read only").is_err());
        std_fs::set_permissions(&path, original_permissions).unwrap();
        std_fs::remove_dir_all(root).unwrap();
    }
}
