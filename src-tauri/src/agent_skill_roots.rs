//! Native skill locations. Discovery and the destination for new installs are separate.
use super::{AgentTargetId, HashMap, Path, PathBuf};
use super::{AppHandle, UserInstalledSkill, UserSkillState, URL_SAFE_NO_PAD};
use base64::Engine;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectedSkillFolder {
    path: String,
    enabled_count: Option<usize>,
}

#[tauri::command]
pub(super) async fn get_connected_skill_folders(
    app: AppHandle,
) -> Result<Vec<ConnectedSkillFolder>, String> {
    let mut seen = std::collections::HashSet::new();
    let mut folders = Vec::new();
    for target in super::ALL_AGENT_TARGET_IDS {
        let (roots, _) = agent_read_dirs(&app, target).await?;
        for root in roots {
            let canonical = super::normalized_existing_directory(&root, "skills source")?;
            if !seen.insert(canonical.to_string_lossy().to_lowercase()) {
                continue;
            }
            let path = root.to_string_lossy().to_string();
            let enabled_count =
                tokio::task::spawn_blocking(move || super::inspect_installed_skills(&root))
                    .await
                    .map_err(|error| error.to_string())?
                    .ok()
                    .map(|inventory| {
                        inventory.managed_skill_ids.len()
                            + inventory.custom_skill_ids.len()
                            + inventory.user_installed_skills.len()
                    });
            folders.push(ConnectedSkillFolder {
                path,
                enabled_count,
            });
        }
    }
    Ok(folders)
}

#[tauri::command]
pub(super) async fn open_connected_skill_folder(
    app: AppHandle,
    path: String,
) -> Result<(), String> {
    let mut roots = Vec::new();
    for target in super::ALL_AGENT_TARGET_IDS {
        roots.extend(agent_read_dirs(&app, target).await?.0);
    }
    let directory = authorized_source(&roots, Path::new(&path))?;
    super::open_path_in_file_manager(directory).await
}

pub(super) async fn agent_read_dirs(
    app: &AppHandle,
    target: AgentTargetId,
) -> Result<(Vec<PathBuf>, Vec<String>), String> {
    let settings = super::read_agent_targets_settings(app).await?;
    let mut candidates = Vec::new();
    if let Some(path) = &settings.get(target).skills_dir {
        candidates.push(PathBuf::from(path));
    }
    candidates.extend(super::agent_skills_dir_candidates(target));
    candidates.extend(
        settings
            .get(target)
            .extra_skill_dirs
            .iter()
            .map(PathBuf::from),
    );
    candidates.retain(|path| !is_source_disconnected(settings.get(target), path));
    existing_roots(candidates)
}

fn source_path_key(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('/', "\\")
        .trim_start_matches("\\\\?\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub(super) fn is_source_disconnected(settings: &super::AgentTargetSettings, path: &Path) -> bool {
    let key = source_path_key(path);
    settings
        .disconnected_skill_dirs
        .iter()
        .any(|item| source_path_key(Path::new(item)) == key)
}

fn disconnect_source(
    settings: &mut super::AgentTargetSettings,
    path: &Path,
    destination: Option<&Path>,
) {
    if destination.is_some_and(|current| source_path_key(current) == source_path_key(path)) {
        settings.disconnected_destination = Some(path.to_string_lossy().to_string());
    }
    if !is_source_disconnected(settings, path) {
        settings
            .disconnected_skill_dirs
            .push(path.to_string_lossy().to_string());
    }
}

pub(super) fn reconnect_source(settings: &mut super::AgentTargetSettings, path: &Path) {
    let key = source_path_key(path);
    settings
        .disconnected_skill_dirs
        .retain(|item| source_path_key(Path::new(item)) != key);
    if settings
        .disconnected_destination
        .as_deref()
        .is_some_and(|item| source_path_key(Path::new(item)) == key)
    {
        settings.disconnected_destination = None;
    }
}

fn reconnect_saved_source(
    settings: &mut super::AgentTargetSettings,
    path: &Path,
    standard_paths: &[PathBuf],
) {
    let key = source_path_key(path);
    let mut configured = settings
        .skills_dir
        .iter()
        .chain(settings.extra_skill_dirs.iter());
    let still_configured = configured.any(|item| source_path_key(Path::new(item)) == key)
        || standard_paths
            .iter()
            .any(|item| source_path_key(item) == key);
    // Changing the destination replaces skills_dir; undo must retain the old folder as a source.
    if !still_configured {
        settings
            .extra_skill_dirs
            .push(path.to_string_lossy().to_string());
    }
    reconnect_source(settings, path);
}

pub(super) fn installation_destination(
    settings: &super::AgentTargetSettings,
    candidates: Vec<PathBuf>,
) -> Option<PathBuf> {
    if settings.disconnected_destination.is_some() {
        return None;
    }
    if let Some(path) = settings
        .skills_dir
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
    {
        return (!is_source_disconnected(settings, &path)).then_some(path);
    }
    candidates
        .into_iter()
        .find(|path| path.is_dir() && !is_source_disconnected(settings, path))
}

fn existing_roots(candidates: Vec<PathBuf>) -> Result<(Vec<PathBuf>, Vec<String>), String> {
    let mut roots = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut warnings = Vec::new();
    for path in candidates {
        if !path.exists() {
            continue;
        }
        match super::normalized_existing_directory(&path, "skills source") {
            Ok(canonical) => {
                if seen.insert(canonical.to_string_lossy().to_lowercase()) {
                    roots.push(path);
                }
            }
            Err(error) => warnings.push(format!("{}: {error}", path.display())),
        }
    }
    Ok((roots, warnings))
}

pub(super) async fn resolve_user_source_dir(
    app: &AppHandle,
    target: AgentTargetId,
    requested: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(requested) = requested {
        let (roots, _) = agent_read_dirs(app, target).await?;
        return authorized_source(&roots, Path::new(requested));
    }
    // Backwards compatibility for callers predating source-aware requests.
    super::resolve_agent_target_dir(app, target)
        .await?
        .ok_or_else(|| format!("{} skills directory was not found.", target.label()))
}

fn authorized_source(roots: &[PathBuf], requested: &Path) -> Result<PathBuf, String> {
    let requested = super::normalized_existing_directory(requested, "skills source")?;
    for root in roots {
        let canonical = super::normalized_existing_directory(root, "skills source")?;
        if canonical
            .to_string_lossy()
            .eq_ignore_ascii_case(&requested.to_string_lossy())
        {
            return Ok(canonical);
        }
    }
    Err("This skills folder is not a configured source for the selected agent.".into())
}

pub(super) fn source_state_id(root: &Path, id: &str) -> Result<String, String> {
    let canonical = super::normalized_existing_directory(root, "skills source")?;
    let path = canonical
        .join(id)
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase();
    Ok(format!(
        "user-file:{}",
        URL_SAFE_NO_PAD.encode(path.as_bytes())
    ))
}

type SourceInventory = (
    Vec<UserInstalledSkill>,
    Vec<UserInstalledSkill>,
    Vec<String>,
);

pub(super) fn inspect_user_source(
    root: &Path,
    include_managed: bool,
) -> Result<SourceInventory, String> {
    super::normalized_existing_directory(root, "skills source")?;
    let inventory = super::inspect_installed_skills(root)?;
    let mut active = inventory.user_installed_skills;
    if include_managed {
        for id in inventory.managed_skill_ids.into_iter().chain(
            inventory
                .custom_skill_ids
                .into_iter()
                .map(|id| super::custom_skill_install_id(&id)),
        ) {
            if let Some(skill) = super::read_user_installed_skill(&root.join(&id), &id) {
                active.push(skill);
            }
        }
    }
    let mut warnings = Vec::new();
    let mut archived = match super::inspect_archived_user_skills(root) {
        Ok(skills) => skills,
        Err(error) => {
            warnings.push(format!("{}: {error}", root.display()));
            Vec::new()
        }
    };
    for skill in active.iter_mut().chain(archived.iter_mut()) {
        skill.source_dir = Some(root.to_string_lossy().to_string());
        skill.state_id = Some(source_state_id(root, &skill.id)?);
    }
    active.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then(a.id.cmp(&b.id))
    });
    Ok((active, archived, warnings))
}

pub(super) async fn expand_legacy_annotations(
    app: &AppHandle,
    state: &mut UserSkillState,
) -> Result<bool, String> {
    if state.source_identity_version >= 1 {
        return Ok(false);
    }
    // Legacy IDs described the one selected directory. Never assign its notes to copies elsewhere.
    for target in super::ALL_AGENT_TARGET_IDS {
        let settings = super::read_agent_targets_settings(app).await?;
        let root = settings
            .get(target)
            .skills_dir
            .as_ref()
            .map(PathBuf::from)
            .or_else(|| {
                super::agent_skills_dir_candidates(target)
                    .into_iter()
                    .find(|p| p.is_dir())
            });
        let Some(root) = root else {
            continue;
        };
        let Ok((active, archived, _)) = inspect_user_source(&root, false) else {
            continue;
        };
        for skill in active.into_iter().chain(archived) {
            let Some(new_id) = skill.state_id else {
                continue;
            };
            let old_id = format!(
                "user-installed:{}:{}",
                serde_json::to_value(target)
                    .map_err(|e| e.to_string())?
                    .as_str()
                    .unwrap_or_default(),
                skill.id
            );
            alias_annotation(state, &old_id, &new_id);
        }
    }
    state.source_identity_version = 1;
    Ok(true)
}

fn alias_annotation(state: &mut UserSkillState, old_id: &str, new_id: &str) {
    if let Some(note) = state.notes.get(old_id).cloned() {
        state.notes.entry(new_id.to_string()).or_insert(note);
    }
    if state.favorite_skill_ids.iter().any(|id| id == old_id)
        && !state.favorite_skill_ids.iter().any(|id| id == new_id)
    {
        state.favorite_skill_ids.push(new_id.to_string());
    }
}

pub(super) fn project_roots(target: AgentTargetId, project: &Path) -> Vec<PathBuf> {
    let relative: &[&str] = match target {
        AgentTargetId::Codex => &[".agents/skills", ".codex/skills"],
        AgentTargetId::Claude => &[".claude/skills"],
        AgentTargetId::Cursor => &[
            ".cursor/skills",
            ".agents/skills",
            ".claude/skills",
            ".codex/skills",
        ],
        AgentTargetId::GitHubCopilot => &[".github/skills", ".agents/skills", ".claude/skills"],
        AgentTargetId::OpenCode => &[".opencode/skills", ".claude/skills", ".agents/skills"],
        AgentTargetId::Antigravity => &[".agents/skills", ".agent/skills"],
        AgentTargetId::Other => &[],
    };
    let mut roots = Vec::new();
    for directory in project.ancestors() {
        roots.extend(
            relative
                .iter()
                .map(|path| directory.join(path))
                .filter(|path| path.is_dir()),
        );
        if target != AgentTargetId::OpenCode
            && (directory.join(".git").exists() || directory.join(".jj").exists())
        {
            break;
        }
    }
    roots
}

#[tauri::command]
pub(super) async fn add_agent_skill_source(
    app: AppHandle,
    target: AgentTargetId,
    project: bool,
) -> Result<super::CodexSkillsState, String> {
    let selected = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(if project {
                "Select project folder"
            } else {
                "Select additional skills folder"
            })
            .pick_folder()
    })
    .await
    .map_err(|error| error.to_string())?;
    if let Some(selected) = selected {
        super::normalized_existing_directory(&selected, "selected folder")?;
        let candidates = if project {
            project_roots(target, &selected)
        } else {
            vec![selected]
        };
        let (roots, warnings) = existing_roots(candidates)?;
        if roots.is_empty() {
            return Err(warnings.first().cloned().unwrap_or_else(|| "No supported skills folders found in this project. Select a skills folder directly.".into()));
        }
        let _guard = super::lock_agent_target_settings().await;
        let mut settings = super::read_agent_targets_settings(&app).await?;
        for root in roots {
            reconnect_source(settings.get_mut(target), &root);
            let source_key = source_path_key(&root);
            let path = root.to_string_lossy().to_string();
            let extra = &mut settings.get_mut(target).extra_skill_dirs;
            if !extra
                .iter()
                .any(|existing| source_path_key(Path::new(existing)) == source_key)
            {
                extra.push(path);
            }
        }
        super::write_agent_targets_settings(&app, &settings).await?;
    }
    super::agent_target_state(&app, target).await
}

#[tauri::command]
pub(super) async fn remove_agent_skill_source(
    app: AppHandle,
    target: AgentTargetId,
    source_dir: String,
) -> Result<super::CodexSkillsState, String> {
    let _guard = super::lock_agent_target_settings().await;
    let mut settings = super::read_agent_targets_settings(&app).await?;
    ensure_known_source(settings.get(target), target, Path::new(&source_dir))?;
    let destination = installation_destination(
        settings.get(target),
        super::agent_skills_dir_candidates(target),
    );
    disconnect_source(
        settings.get_mut(target),
        Path::new(&source_dir),
        destination.as_deref(),
    );
    super::write_agent_targets_settings(&app, &settings).await?;
    super::agent_target_state(&app, target).await
}

#[tauri::command]
pub(super) async fn reconnect_agent_skill_source(
    app: AppHandle,
    target: AgentTargetId,
    source_dir: String,
) -> Result<super::CodexSkillsState, String> {
    let _guard = super::lock_agent_target_settings().await;
    let mut settings = super::read_agent_targets_settings(&app).await?;
    let source = Path::new(&source_dir);
    ensure_known_source(settings.get(target), target, source)?;
    super::normalized_existing_directory(source, "skills source")?;
    reconnect_saved_source(
        settings.get_mut(target),
        source,
        &super::agent_skills_dir_candidates(target),
    );
    super::write_agent_targets_settings(&app, &settings).await?;
    super::agent_target_state(&app, target).await
}

fn ensure_known_source(
    settings: &super::AgentTargetSettings,
    target: AgentTargetId,
    source: &Path,
) -> Result<(), String> {
    let key = source_path_key(source);
    let configured = settings
        .skills_dir
        .iter()
        .chain(settings.extra_skill_dirs.iter())
        .chain(settings.disconnected_skill_dirs.iter());
    if configured
        .map(Path::new)
        .any(|path| source_path_key(path) == key)
        || super::agent_skills_dir_candidates(target)
            .iter()
            .any(|path| source_path_key(path) == key)
    {
        Ok(())
    } else {
        Err("This skills folder is not a configured source for the selected agent.".into())
    }
}

pub(super) fn global_roots(
    target: AgentTargetId,
    home: Option<&Path>,
    env: &HashMap<String, String>,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut from_env = |key: &str, suffix: &str| {
        if let Some(value) = env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value)
            .filter(|value| !value.trim().is_empty())
        {
            roots.push(PathBuf::from(value).join(suffix));
        }
    };
    match target {
        AgentTargetId::Codex => from_env("CODEX_HOME", "skills"),
        AgentTargetId::Claude => from_env("CLAUDE_CONFIG_DIR", "skills"),
        AgentTargetId::OpenCode => {
            from_env("OPENCODE_CONFIG_DIR", "skills");
            from_env("XDG_CONFIG_HOME", "opencode/skills");
        }
        _ => {}
    }
    if let Some(home) = home {
        let relative: &[&str] = match target {
            AgentTargetId::Codex => &[".agents/skills", ".codex/skills"],
            AgentTargetId::Claude => &[".claude/skills"],
            AgentTargetId::Cursor => &[
                ".cursor/skills",
                ".agents/skills",
                ".claude/skills",
                ".codex/skills",
            ],
            AgentTargetId::GitHubCopilot => &[".copilot/skills", ".agents/skills"],
            AgentTargetId::OpenCode => &[
                ".config/opencode/skills",
                ".claude/skills",
                ".agents/skills",
            ],
            AgentTargetId::Antigravity => &[
                ".gemini/config/skills",
                ".agents/skills",
                ".gemini/antigravity/skills",
                ".gemini/antigravity-cli/skills",
                ".gemini/skills",
            ],
            AgentTargetId::Other => &[],
        };
        roots.extend(relative.iter().map(|relative| home.join(relative)));
    }
    if target == AgentTargetId::OpenCode {
        if let Some((_, path)) = env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PROGRAMDATA"))
        {
            if !path.trim().is_empty() {
                roots.push(PathBuf::from(path).join("opencode/skills"));
            }
        }
    }
    super::dedupe_paths(roots)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "skillzvault-sources-{}",
            super::super::Uuid::new_v4()
        ));
        for source in ["one", "two"] {
            let skill = root.join(source).join("twin");
            std::fs::create_dir_all(skill.join("references")).unwrap();
            std::fs::write(
                skill.join("SKILL.md"),
                format!("---\nname: Twin\n---\n{source}"),
            )
            .unwrap();
            std::fs::write(skill.join("references/keep.txt"), source).unwrap();
        }
        root
    }

    #[test]
    fn duplicate_names_toggle_only_selected_instance_and_keep_identity_and_annotations() {
        let root = fixture();
        let one = root.join("one");
        let two = root.join("two");
        let (active, _, _) = inspect_user_source(&one, true).unwrap();
        let (other, _, _) = inspect_user_source(&two, true).unwrap();
        let first_id = active[0].state_id.as_ref().unwrap();
        let second_id = other[0].state_id.as_ref().unwrap();
        assert_ne!(first_id, second_id);
        let mut state = UserSkillState::default();
        super::super::update_user_skill_note(&mut state, first_id, "first note").unwrap();
        super::super::update_user_skill_note(&mut state, second_id, "second note").unwrap();
        super::super::archive_skill_instance(&one, "twin", true).unwrap();
        let (active, archived, _) = inspect_user_source(&one, true).unwrap();
        assert!(active.is_empty());
        assert_eq!(archived[0].state_id.as_ref().unwrap(), first_id);
        assert!(two.join("twin/SKILL.md").is_file());
        super::super::restore_user_skill(&one, "twin").unwrap();
        assert_eq!(source_state_id(&one, "twin").unwrap(), *first_id);
        assert_eq!(state.notes[first_id], "first note");
        assert_eq!(state.notes[second_id], "second note");
        assert_eq!(
            std::fs::read_to_string(one.join("twin/references/keep.txt")).unwrap(),
            "one"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn root_aliases_are_deduplicated_and_unconnected_sources_refused() {
        let root = fixture();
        let one = root.join("one");
        let (roots, warnings) = existing_roots(vec![one.clone(), one.join(".")]).unwrap();
        assert_eq!(roots.len(), 1);
        assert!(warnings.is_empty());
        assert!(authorized_source(&roots, &root.join("two")).is_err());
        assert!(authorized_source(&roots, &one.join(".")).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn disconnecting_default_destination_persists_without_moving_files_and_undo_restores_it() {
        let root = fixture();
        let one = root.join("one");
        let two = root.join("two");
        let candidates = vec![one.clone(), two.clone()];
        let mut settings = super::super::AgentTargetSettings::default();
        let destination = installation_destination(&settings, candidates.clone());
        disconnect_source(&mut settings, &one, destination.as_deref());
        let bytes = serde_json::to_vec(&settings).unwrap();
        let mut loaded: super::super::AgentTargetSettings = serde_json::from_slice(&bytes).unwrap();
        assert!(installation_destination(&loaded, candidates.clone()).is_none());
        assert!(is_source_disconnected(&loaded, &one.join(".")));
        assert!(!is_source_disconnected(&loaded, &two));
        assert_eq!(
            std::fs::read_to_string(one.join("twin/references/keep.txt")).unwrap(),
            "one"
        );
        assert!(one.join("twin/SKILL.md").is_file());
        reconnect_source(&mut loaded, &one);
        assert_eq!(installation_destination(&loaded, candidates), Some(one));
        assert!(loaded.extra_skill_dirs.is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn undo_keeps_a_new_destination_and_other_disconnected_sources() {
        let root = fixture();
        let one = root.join("one");
        let two = root.join("two");
        let mut settings = super::super::AgentTargetSettings::default();
        settings
            .extra_skill_dirs
            .push(two.to_string_lossy().to_string());
        disconnect_source(&mut settings, &one, Some(&one));
        disconnect_source(&mut settings, &two, None);
        reconnect_source(&mut settings, &two);
        assert!(installation_destination(&settings, vec![two.clone()]).is_none());
        settings.skills_dir = Some(two.to_string_lossy().to_string());
        settings.disconnected_destination = None;
        reconnect_saved_source(&mut settings, &one, &[]);
        assert_eq!(
            installation_destination(&settings, vec![one.clone(), two.clone()]),
            Some(two.clone())
        );
        assert_eq!(
            settings.extra_skill_dirs,
            vec![
                two.to_string_lossy().to_string(),
                one.to_string_lossy().to_string()
            ]
        );
        reconnect_saved_source(&mut settings, &one.join("."), &[]);
        assert_eq!(settings.extra_skill_dirs.len(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn disconnecting_an_additional_or_missing_source_does_not_change_destination() {
        let root = fixture();
        let one = root.join("one");
        let two = root.join("two");
        let mut all = super::super::AgentTargetsSettings::default();
        all.codex.skills_dir = Some(one.to_string_lossy().to_string());
        all.codex
            .extra_skill_dirs
            .push(two.to_string_lossy().to_string());
        disconnect_source(&mut all.codex, &two, Some(&one));
        assert_eq!(
            installation_destination(&all.codex, vec![]),
            Some(one.clone())
        );
        assert!(!is_source_disconnected(&all.claude, &two));
        let missing = root.join("missing");
        all.codex
            .extra_skill_dirs
            .push(missing.to_string_lossy().to_string());
        ensure_known_source(&all.codex, AgentTargetId::Codex, &missing).unwrap();
        disconnect_source(&mut all.codex, &missing, Some(&one));
        assert!(is_source_disconnected(&all.codex, &missing));
        assert_eq!(installation_destination(&all.codex, vec![]), Some(one));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_archive_does_not_hide_active_skills() {
        let root = fixture();
        let one = root.join("one");
        let archive = super::super::user_archived_skills_dir(&one).unwrap();
        std::fs::create_dir(&archive).unwrap();
        let (active, archived, warnings) = inspect_user_source(&one, true).unwrap();
        assert_eq!(active.len(), 1);
        assert!(archived.is_empty());
        assert_eq!(warnings.len(), 1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn additional_managed_copies_are_visible_and_reversible() {
        let root = fixture();
        let one = root.join("one");
        let skill = one.join("twin");
        super::super::write_skill_ownership_marker(&skill, "twin").unwrap();
        super::super::write_skill_install_manifest(&skill, "twin", &[vec!["SKILL.md".into()]])
            .unwrap();
        assert!(inspect_user_source(&one, false).unwrap().0.is_empty());
        assert_eq!(inspect_user_source(&one, true).unwrap().0.len(), 1);
        super::super::archive_skill_instance(&one, "twin", true).unwrap();
        super::super::restore_user_skill(&one, "twin").unwrap();
        super::super::validate_owned_skill_directory(&skill, "twin").unwrap();
        assert_eq!(
            std::fs::read_to_string(skill.join("references/keep.txt")).unwrap(),
            "one"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_annotation_aliases_retain_originals_and_respect_existing_notes() {
        let mut state = UserSkillState::default();
        state.notes.insert("old".into(), "original".into());
        state.favorite_skill_ids.push("old".into());
        alias_annotation(&mut state, "old", "new");
        assert_eq!(state.notes["old"], "original");
        assert_eq!(state.notes["new"], "original");
        assert!(state.favorite_skill_ids.contains(&"old".into()));
        state.notes.insert("new".into(), "edited".into());
        alias_annotation(&mut state, "old", "new");
        assert_eq!(state.notes["new"], "edited");
        state.source_identity_version = 1;
        super::super::update_user_skill_note(&mut state, "new", "").unwrap();
        let restored: UserSkillState =
            serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert_eq!(restored.source_identity_version, 1);
        assert!(!restored.notes.contains_key("new"));
        assert_eq!(restored.notes["old"], "original");
    }

    #[test]
    fn project_discovery_stops_at_repository_boundary() {
        let root = fixture();
        let project = root.join("project");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        std::fs::create_dir_all(project.join(".agents/skills")).unwrap();
        std::fs::create_dir_all(project.join(".codex/skills")).unwrap();
        std::fs::create_dir_all(project.join("nested")).unwrap();
        std::fs::create_dir_all(root.join(".agents/skills")).unwrap();
        assert_eq!(
            project_roots(AgentTargetId::Codex, &project.join("nested")),
            vec![
                project.join(".agents/skills"),
                project.join(".codex/skills")
            ]
        );
        assert!(project_roots(AgentTargetId::Other, &project).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn codex_includes_shared_and_legacy_roots_even_with_override() {
        let env = HashMap::from([("CODEX_HOME".into(), "C:/isolated".into())]);
        let roots = global_roots(AgentTargetId::Codex, Some(Path::new("C:/user")), &env);
        assert_eq!(
            roots,
            vec![
                PathBuf::from("C:/isolated/skills"),
                PathBuf::from("C:/user/.agents/skills"),
                PathBuf::from("C:/user/.codex/skills")
            ]
        );
    }

    #[test]
    fn claude_uses_documented_override_not_claude_home() {
        let env = HashMap::from([
            ("CLAUDE_CONFIG_DIR".into(), "C:/profile".into()),
            ("CLAUDE_HOME".into(), "C:/wrong".into()),
        ]);
        let roots = global_roots(AgentTargetId::Claude, Some(Path::new("C:/user")), &env);
        assert_eq!(
            roots,
            vec![
                PathBuf::from("C:/profile/skills"),
                PathBuf::from("C:/user/.claude/skills")
            ]
        );
    }

    #[test]
    fn compatibility_roots_and_custom_target_are_explicit() {
        let home = Some(Path::new("C:/user"));
        let env = HashMap::new();
        assert_eq!(global_roots(AgentTargetId::Cursor, home, &env).len(), 4);
        assert_eq!(
            global_roots(AgentTargetId::GitHubCopilot, home, &env).len(),
            2
        );
        assert_eq!(global_roots(AgentTargetId::OpenCode, home, &env).len(), 3);
        assert_eq!(
            global_roots(AgentTargetId::Antigravity, home, &env).len(),
            5
        );
        assert!(global_roots(AgentTargetId::Other, home, &env).is_empty());
    }
}
