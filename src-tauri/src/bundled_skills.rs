//! Read the optional library from the executable; persist only user overrides.
use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::io::Cursor;
#[cfg(not(test))]
use std::io::{Seek, SeekFrom};

// Bounds embedded archive entries only; user reference files are streamed without a size cap.
const MAX_EMBEDDED_SKILL_FILE_BYTES: u64 = 25 * 1024 * 1024;

#[cfg(test)]
static ARCHIVE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/portable-library.zip"));
#[cfg(not(test))]
static ARCHIVE_BYTES: OnceLock<Result<Vec<u8>, String>> = OnceLock::new();

fn archive_bytes() -> Result<&'static [u8], String> {
    #[cfg(test)]
    {
        Ok(ARCHIVE)
    }
    #[cfg(not(test))]
    ARCHIVE_BYTES
        .get_or_init(|| {
            let mut file = std_fs::File::open(std::env::current_exe().map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            let size = file.metadata().map_err(|e| e.to_string())?.len();
            if size < 16 {
                return Ok(Vec::new());
            }
            file.seek(SeekFrom::End(-16)).map_err(|e| e.to_string())?;
            let mut footer = [0_u8; 16];
            file.read_exact(&mut footer).map_err(|e| e.to_string())?;
            if &footer[..8] != b"SVLIB001" {
                return Ok(Vec::new());
            }
            let length = u64::from_le_bytes(
                footer[8..]
                    .try_into()
                    .map_err(|_| "Invalid library footer")?,
            );
            if length > 300 * 1024 * 1024 || length > size - 16 {
                return Err("Invalid embedded library size.".into());
            }
            file.seek(SeekFrom::Start(size - 16 - length))
                .map_err(|e| e.to_string())?;
            let mut bytes = vec![0; length as usize];
            file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
            Ok(bytes)
        })
        .as_ref()
        .map(|bytes| bytes.as_slice())
        .map_err(Clone::clone)
}

static CATALOG: OnceLock<Result<Vec<BundledSkill>, String>> = OnceLock::new();

#[derive(Deserialize)]
struct BundledSkill {
    #[serde(flatten)]
    skill: CustomSkill,
    files: Vec<String>,
}

fn catalog() -> Result<&'static Vec<BundledSkill>, String> {
    CATALOG
        .get_or_init(|| {
            if archive_bytes()?.is_empty() {
                return Ok(Vec::new());
            }
            let mut zip =
                ZipArchive::new(Cursor::new(archive_bytes()?)).map_err(|e| e.to_string())?;
            let file = zip.by_name("skills.json").map_err(|e| e.to_string())?;
            if file.size() > 64 * 1024 * 1024 {
                return Err("Embedded catalog is too large.".into());
            }
            let skills: Vec<BundledSkill> =
                serde_json::from_reader(file).map_err(|e| e.to_string())?;
            let mut ids = HashSet::new();
            for entry in &skills {
                validate_custom_skill_id(&entry.skill.id)?;
                if !ids.insert(&entry.skill.id) {
                    return Err("Duplicate bundled skill.".into());
                }
                for path in &entry.files {
                    components(path)?;
                }
            }
            Ok(skills)
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn components(path: &str) -> Result<Vec<String>, String> {
    let parts: Vec<_> = path.split('/').map(str::to_string).collect();
    safe_child_path(Path::new("library"), &parts)?;
    if is_reserved_skill_install_path(&parts) {
        return Err("Reserved library path.".into());
    }
    Ok(parts)
}

fn entry(id: &str) -> Result<&'static BundledSkill, String> {
    catalog()?
        .iter()
        .find(|e| e.skill.id == id)
        .ok_or_else(|| "Bundled skill not found.".into())
}

pub(super) fn contains(id: &str) -> Result<bool, String> {
    Ok(catalog()?.iter().any(|e| e.skill.id == id))
}

#[derive(Serialize)]
pub(super) struct LibraryNotices {
    sources: String,
    texts: String,
}

pub(super) fn license_notices() -> Result<Option<LibraryNotices>, String> {
    let skills = catalog()?;
    if skills.is_empty() {
        return Ok(None);
    }

    let mut zip = ZipArchive::new(Cursor::new(archive_bytes()?)).map_err(|e| e.to_string())?;
    let mut sources = BTreeMap::<&str, BTreeMap<&str, usize>>::new();
    let mut notices = BTreeMap::<String, BTreeSet<(&str, &str)>>::new();
    for entry in skills {
        let (repo, license) = entry
            .skill
            .metadata
            .as_ref()
            .map(|metadata| (metadata.source_repo.as_str(), metadata.license.as_str()))
            .unwrap_or(("Unknown source", "Unspecified"));
        *sources.entry(repo).or_default().entry(license).or_default() += 1;

        // The library manifest lists the original license and notice files under _upstream.
        for name in entry.files.iter().filter(|name| {
            name.starts_with("_upstream/") && name.as_str() != "_upstream/source.json"
        }) {
            let mut file = zip
                .by_name(&format!("{}/{name}", entry.skill.id))
                .map_err(|error| error.to_string())?;
            if file.size() > MAX_EMBEDDED_SKILL_FILE_BYTES {
                return Err("A bundled license file exceeds the supported size.".into());
            }
            let mut content = String::new();
            file.read_to_string(&mut content)
                .map_err(|error| error.to_string())?;
            notices.entry(content).or_default().insert((repo, name));
        }
    }

    let mut summary = format!(
        "{} skills from {} source repositories.\n\n",
        skills.len(),
        sources.len()
    );
    for (repo, licenses) in sources {
        writeln!(summary, "{repo}").expect("writing to a String");
        for (license, count) in licenses {
            writeln!(summary, "  {license}: {count}").expect("writing to a String");
        }
    }

    let mut notices: Vec<_> = notices.into_iter().collect();
    notices.sort_unstable_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    let mut texts = String::new();
    for (content, attribution) in notices {
        texts.push_str("================================================================\n");
        for (repo, name) in attribution {
            writeln!(texts, "{repo} · {name}").expect("writing to a String");
        }
        texts.push('\n');
        texts.push_str(&content);
        texts.push_str("\n\n");
    }
    Ok(Some(LibraryNotices {
        sources: summary,
        texts,
    }))
}

fn hidden_path(root: &Path) -> Result<PathBuf, String> {
    Ok(root
        .parent()
        .ok_or("Library has no parent directory.")?
        .join("hidden-skills.json"))
}

fn hidden(root: &Path) -> Result<HashSet<String>, String> {
    match std_fs::read(hidden_path(root)?) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(HashSet::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn validate_optional_root(root: &Path) -> Result<(), String> {
    match std_fs::symlink_metadata(root) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err("Custom skills storage is unavailable.".into())
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub(super) fn read(root: &Path, id: &str) -> Result<CustomSkill, String> {
    validate_optional_root(root)?;
    let mut skill = entry(id)?.skill.clone();
    let folder = safe_child_path(root, &[id.to_string()])?;
    if folder.exists() {
        let local = read_custom_skill(&folder, id)?;
        if local.description != skill.description {
            if let Some(metadata) = &mut skill.metadata {
                metadata.i18n.clear();
            }
        }
        skill.name = local.name;
        skill.description = local.description;
        skill.markdown = local.markdown;
        for reference in local.references {
            skill
                .references
                .retain(|r| !r.name.eq_ignore_ascii_case(&reference.name));
            skill.references.push(reference);
        }
    }
    Ok(skill)
}

pub(super) fn list(root: &Path) -> Result<Vec<CustomSkill>, String> {
    let removed = hidden(root)?;
    let mut skills = read_custom_skills(root)?;
    skills.retain(|s| !catalog().is_ok_and(|c| c.iter().any(|e| e.skill.id == s.id)));
    for entry in catalog()? {
        if !removed.contains(&entry.skill.id) {
            skills.push(read(root, &entry.skill.id)?);
        }
    }
    skills.sort_by_cached_key(|s| (s.name.to_lowercase(), s.id.clone()));
    Ok(skills)
}

// Called only for a newly created, app-owned destination. Every path is validated
// and every file uses create_new so existing user files are never overwritten.
fn write_files(root: &Path, id: &str, destination: &Path) -> Result<Vec<Vec<String>>, String> {
    validate_optional_root(root)?;
    let entry = entry(id)?;
    let local = safe_child_path(root, &[id.to_string()])?;
    let mut zip = ZipArchive::new(Cursor::new(archive_bytes()?)).map_err(|e| e.to_string())?;
    let mut names = entry.files.clone();
    if local.exists() {
        for (reference, _) in read_custom_skill_reference_paths(&local)? {
            let name = format!("references/{}", reference.name);
            if !names.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
                names.push(name);
            }
        }
    }
    let mut manifest = Vec::new();
    for name in names {
        let parts = components(&name)?;
        let target = safe_child_path(destination, &parts)?;
        let override_path = safe_child_path(&local, &parts)?;
        let use_override = override_path.exists();
        if let Some(parent) = target.parent() {
            std_fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if use_override {
            ensure_directory_tree_has_no_symlinks(&local)?;
            copy_custom_skill_reference(&override_path, &target)?;
        } else {
            let mut file = zip
                .by_name(&format!("{id}/{name}"))
                .map_err(|e| e.to_string())?;
            if is_zip_symlink(&file) || file.size() > MAX_EMBEDDED_SKILL_FILE_BYTES {
                return Err("Embedded skill file exceeds supported limits.".into());
            }
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            let mut output = std_fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| e.to_string())?;
            output.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        manifest.push(parts);
    }
    Ok(manifest)
}

pub(super) fn install(root: &Path, id: &str, destination: &Path) -> Result<(), String> {
    if hidden(root)?.contains(id) {
        return Err("This bundled skill was removed from the library.".into());
    }
    let install_id = custom_skill_install_id(id);
    match std_fs::symlink_metadata(destination) {
        Ok(_) => {
            validate_owned_skill_source(destination, &install_id, SKILL_OWNERSHIP_SOURCE_CUSTOM)?;
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let parent = destination
        .parent()
        .ok_or("Install destination has no parent.")?;
    let temporary = parent.join(format!(".skillzvault-stage-{}", Uuid::new_v4().simple()));
    std_fs::create_dir(&temporary).map_err(|e| e.to_string())?;
    let result = (|| {
        let files = write_files(root, id, &temporary)?;
        write_skill_ownership_marker_with_source(
            &temporary,
            &install_id,
            SKILL_OWNERSHIP_SOURCE_CUSTOM,
        )?;
        write_skill_install_manifest(&temporary, &install_id, &files)?;
        if destination.exists() {
            remove_owned_skill_directory(destination, &install_id)?;
        }
        std_fs::rename(&temporary, destination).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std_fs::remove_dir_all(&temporary);
    }
    result
}

pub(super) fn export(root: &Path, id: &str) -> Result<PathBuf, String> {
    let parent = root
        .parent()
        .ok_or("Library has no parent directory.")?
        .join("exports");
    std_fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    validate_optional_root(&parent)?;
    let destination = parent.join(format!(
        "{id}-{}",
        &Uuid::new_v4().simple().to_string()[..8]
    ));
    std_fs::create_dir(&destination).map_err(|e| e.to_string())?;
    if let Err(error) = write_files(root, id, &destination) {
        let _ = std_fs::remove_dir_all(&destination);
        return Err(error);
    }
    Ok(destination)
}

pub(super) fn delete(root: &Path, id: &str, installations: &[PathBuf]) -> Result<(), String> {
    validate_optional_root(root)?;
    let mut removed = hidden(root)?;
    let install_id = custom_skill_install_id(id);
    let local = safe_child_path(root, &[id.to_string()])?;
    if local.exists() {
        ensure_directory_tree_has_no_symlinks(&local)?;
    }
    for path in installations {
        if path.exists() {
            validate_owned_skill_source(path, &install_id, SKILL_OWNERSHIP_SOURCE_CUSTOM)?;
        }
    }
    for path in installations {
        remove_owned_skill_directory(path, &install_id)?;
    }
    if local.exists() {
        std_fs::remove_dir_all(&local).map_err(|e| e.to_string())?;
    }
    removed.insert(id.to_string());
    let destination = hidden_path(root)?;
    persistence::atomic_write_blocking(
        &destination,
        &serde_json::to_vec(&removed).map_err(|e| e.to_string())?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_paths_reject_traversal_and_ownership_markers() {
        assert!(components("../escape").is_err());
        assert!(components("references/CON.txt").is_err());
        assert!(components(SKILL_OWNERSHIP_MARKER_FILE_NAME).is_err());
        assert!(components("scripts/example.py").is_ok());
    }

    #[test]
    fn embedded_library_is_complete_and_readable_without_extraction() {
        let library = catalog().unwrap();
        if ARCHIVE.is_empty() {
            assert!(library.is_empty());
            return;
        }
        let mut zip = ZipArchive::new(Cursor::new(ARCHIVE)).unwrap();
        for item in library {
            assert!(!item.skill.markdown.trim().is_empty());
            for file in &item.files {
                assert!(zip.by_name(&format!("{}/{file}", item.skill.id)).is_ok());
            }
        }
    }

    #[test]
    fn full_library_lists_without_creating_custom_storage() {
        let root = std::env::temp_dir().join(format!("skillzvault-list-{}", Uuid::new_v4()));
        assert_eq!(
            list(&root.join("custom-skills")).unwrap().len(),
            catalog().unwrap().len()
        );
        assert!(!root.exists());
    }

    #[test]
    fn largest_bundled_skill_installs_all_files_and_can_be_removed() {
        let Some(skill) = catalog().unwrap().iter().max_by_key(|s| s.files.len()) else {
            return;
        };
        let root = std::env::temp_dir().join(format!("skillzvault-install-{}", Uuid::new_v4()));
        std_fs::create_dir(&root).unwrap();
        let destination = root.join("installed");
        install(&root.join("custom-skills"), &skill.skill.id, &destination).unwrap();
        for file in &skill.files {
            assert!(destination.join(file).is_file(), "Missing {file}");
        }
        assert!(!root.join("custom-skills").exists());
        remove_owned_skill_directory(&destination, &custom_skill_install_id(&skill.skill.id))
            .unwrap();
        assert!(!destination.exists());
        std_fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn bundled_overrides_persist_and_user_owned_destinations_are_preserved() {
        let Some(skill) = catalog().unwrap().iter().find(|s| s.files.len() < 10) else {
            return;
        };
        let root = std::env::temp_dir().join(format!("skillzvault-override-{}", Uuid::new_v4()));
        let custom = root.join("custom-skills");
        let local = custom.join(&skill.skill.id);
        std_fs::create_dir_all(&local).unwrap();
        let markdown = "---\nname: Edited skill\ndescription: Local override\n---\n\n# Edited\n";
        std_fs::write(local.join("SKILL.md"), markdown).unwrap();
        std_fs::create_dir(local.join("references")).unwrap();
        let large_reference = local.join("references/large-user-reference.bin");
        std_fs::File::create(&large_reference)
            .unwrap()
            .set_len(26 * 1024 * 1024)
            .unwrap();
        assert_eq!(read(&custom, &skill.skill.id).unwrap().markdown, markdown);
        let destination = root.join("installed");
        std_fs::create_dir(&destination).unwrap();
        std_fs::write(destination.join("user.txt"), "keep").unwrap();
        assert!(install(&custom, &skill.skill.id, &destination).is_err());
        assert_eq!(
            std_fs::read_to_string(destination.join("user.txt")).unwrap(),
            "keep"
        );
        let managed = root.join("managed");
        install(&custom, &skill.skill.id, &managed).unwrap();
        assert_eq!(
            std_fs::metadata(managed.join("references/large-user-reference.bin"))
                .unwrap()
                .len(),
            26 * 1024 * 1024
        );
        assert_eq!(
            std_fs::read_to_string(managed.join("SKILL.md")).unwrap(),
            markdown
        );
        delete(&custom, &skill.skill.id, std::slice::from_ref(&managed)).unwrap();
        assert!(!managed.exists());
        assert!(!local.exists());
        assert!(hidden(&custom).unwrap().contains(&skill.skill.id));
        assert_eq!(list(&custom).unwrap().len(), catalog().unwrap().len() - 1);
        std_fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn metadata_survives_instruction_edits_and_translation_is_removed_for_changed_description() {
        let Some(entry) = catalog().unwrap().iter().find(|e| {
            e.skill
                .metadata
                .as_ref()
                .is_some_and(|m| !m.i18n.is_empty())
        }) else {
            assert!(
                ARCHIVE.is_empty(),
                "The full bundle must retain localized metadata"
            );
            return;
        };
        let root = std::env::temp_dir().join(format!("skillzvault-metadata-{}", Uuid::new_v4()));
        let local = root.join(&entry.skill.id);
        std_fs::create_dir_all(&local).unwrap();
        let original = entry.skill.description.as_deref().unwrap_or_default();
        let markdown =
            canonical_custom_skill_markdown(&entry.skill.name, original, "# Edited instructions")
                .unwrap();
        std_fs::write(local.join("SKILL.md"), markdown).unwrap();
        let unchanged = read(&root, &entry.skill.id).unwrap();
        assert!(!unchanged.metadata.as_ref().unwrap().i18n.is_empty());
        assert_eq!(unchanged.description.as_deref(), Some(original));
        let changed =
            canonical_custom_skill_markdown(&entry.skill.name, "User description", "# Edited")
                .unwrap();
        std_fs::write(local.join("SKILL.md"), changed).unwrap();
        let edited = read(&root, &entry.skill.id).unwrap();
        let metadata = edited.metadata.unwrap();
        assert!(metadata.i18n.is_empty());
        assert_eq!(
            metadata.source_repo,
            entry.skill.metadata.as_ref().unwrap().source_repo
        );
        assert_eq!(metadata.tags, entry.skill.metadata.as_ref().unwrap().tags);
        std_fs::remove_dir_all(root).unwrap();
    }
}
