#[cfg(not(all(target_os = "windows", target_arch = "x86_64")))]
compile_error!("Skillz Vault supports only 64-bit Windows 10 and Windows 11.");

mod agent_skill_roots;
mod bundled_skills;
mod local_skill_edit;
mod persistence;
use agent_skill_roots::{agent_read_dirs, inspect_user_source, resolve_user_source_dir};

use std::{
    collections::{HashMap, HashSet},
    fs as std_fs,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::fs;
use url::Url;
use uuid::Uuid;
use zip::ZipArchive;

use persistence::{atomic_replace_file_blocking, atomic_write};

const MAX_MANIFEST_ENTRIES: usize = 4_096;
const USER_SKILL_STATE_FILE_NAME: &str = "user-skill-state.json";
const MAX_USER_SKILL_NOTE_CHARS: usize = 1_000;
const MAX_SKILL_MARKDOWN_BYTES: u64 = 2 * 1024 * 1024;
const MAX_USER_SKILL_DESCRIPTION_CHARS: usize = 320;
const USER_ARCHIVED_SKILLS_DIR_PREFIX: &str = ".skillzvault-user-archived-";
const USER_ARCHIVE_MARKER_FILE_NAME: &str = ".skillzvault-user-archive.json";
const USER_ARCHIVE_MARKER_VERSION: u8 = 1;
const MAX_USER_ARCHIVE_MARKER_BYTES: u64 = 4 * 1024;
const MAX_CUSTOM_SKILL_NAME_CHARS: usize = 100;
const MAX_CUSTOM_SKILL_DESCRIPTION_CHARS: usize = 1024;
const CUSTOM_SKILLS_DIR_NAME: &str = "custom-skills";
const CUSTOM_SKILL_REFERENCES_DIR_NAME: &str = "references";
const CUSTOM_SKILL_INSTALL_PREFIX: &str = "local-";
const SKILL_OWNERSHIP_SOURCE_CATALOG: &str = "catalog";
const SKILL_OWNERSHIP_SOURCE_CUSTOM: &str = "custom";
const SKILL_OWNERSHIP_MARKER_FILE_NAME: &str = ".skillzvault-owned.json";
const SKILL_OWNERSHIP_MARKER_VERSION: u8 = 1;
const MAX_SKILL_OWNERSHIP_MARKER_BYTES: u64 = 1_024;
const SKILL_INSTALL_MANIFEST_FILE_NAME: &str = ".skillzvault-install-manifest.json";
const SKILL_INSTALL_MANIFEST_VERSION: u8 = 1;
const MAX_SKILL_INSTALL_MANIFEST_BYTES: u64 = 512 * 1024;
static USER_SKILL_STATE_WRITE_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillOwnershipMarker {
    format_version: u8,
    skill_id: String,
    #[serde(default = "default_skill_ownership_source")]
    source: String,
}

fn default_skill_ownership_source() -> String {
    SKILL_OWNERSHIP_SOURCE_CATALOG.to_string()
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillInstallManifest {
    format_version: u8,
    skill_id: String,
    files: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserArchiveMarker {
    format_version: u8,
    skills_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexSettings {
    skills_dir: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Eq, PartialEq, Hash)]
#[serde(rename_all = "kebab-case")]
enum AgentTargetId {
    Codex,
    Claude,
    Cursor,
    #[serde(rename = "github-copilot")]
    GitHubCopilot,
    #[serde(rename = "opencode")]
    OpenCode,
    Antigravity,
    Other,
}

impl AgentTargetId {
    fn label(self) -> &'static str {
        match self {
            AgentTargetId::Codex => "Codex",
            AgentTargetId::Claude => "Claude Code",
            AgentTargetId::Cursor => "Cursor",
            AgentTargetId::GitHubCopilot => "GitHub Copilot",
            AgentTargetId::OpenCode => "OpenCode",
            AgentTargetId::Antigravity => "Antigravity",
            AgentTargetId::Other => "Custom",
        }
    }

    fn settings_title(self) -> &'static str {
        match self {
            AgentTargetId::Codex => "Select Codex skills directory",
            AgentTargetId::Claude => "Select Claude Code skills directory",
            AgentTargetId::Cursor => "Select Cursor skills directory",
            AgentTargetId::GitHubCopilot => "Select GitHub Copilot skills directory",
            AgentTargetId::OpenCode => "Select OpenCode skills directory",
            AgentTargetId::Antigravity => "Select Antigravity skills directory",
            AgentTargetId::Other => "Select custom skills directory",
        }
    }
}

const ALL_AGENT_TARGET_IDS: [AgentTargetId; 7] = [
    AgentTargetId::Codex,
    AgentTargetId::Claude,
    AgentTargetId::Cursor,
    AgentTargetId::GitHubCopilot,
    AgentTargetId::OpenCode,
    AgentTargetId::Antigravity,
    AgentTargetId::Other,
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AgentTargetSettings {
    skills_dir: Option<String>,
    #[serde(default)]
    extra_skill_dirs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    disconnected_skill_dirs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    disconnected_destination: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AgentTargetsSettings {
    #[serde(default)]
    codex: AgentTargetSettings,
    #[serde(default)]
    claude: AgentTargetSettings,
    #[serde(default)]
    cursor: AgentTargetSettings,
    #[serde(default)]
    github_copilot: AgentTargetSettings,
    #[serde(default)]
    opencode: AgentTargetSettings,
    #[serde(default)]
    antigravity: AgentTargetSettings,
    #[serde(default)]
    other: AgentTargetSettings,
}

impl AgentTargetsSettings {
    fn get(&self, target: AgentTargetId) -> &AgentTargetSettings {
        match target {
            AgentTargetId::Codex => &self.codex,
            AgentTargetId::Claude => &self.claude,
            AgentTargetId::Cursor => &self.cursor,
            AgentTargetId::GitHubCopilot => &self.github_copilot,
            AgentTargetId::OpenCode => &self.opencode,
            AgentTargetId::Antigravity => &self.antigravity,
            AgentTargetId::Other => &self.other,
        }
    }

    fn get_mut(&mut self, target: AgentTargetId) -> &mut AgentTargetSettings {
        match target {
            AgentTargetId::Codex => &mut self.codex,
            AgentTargetId::Claude => &mut self.claude,
            AgentTargetId::Cursor => &mut self.cursor,
            AgentTargetId::GitHubCopilot => &mut self.github_copilot,
            AgentTargetId::OpenCode => &mut self.opencode,
            AgentTargetId::Antigravity => &mut self.antigravity,
            AgentTargetId::Other => &mut self.other,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CodexSkillsState {
    status: String,
    target: AgentTargetId,
    label: String,
    skills_dir: Option<String>,
    installed_skill_ids: Vec<String>,
    custom_skill_ids: Vec<String>,
    user_installed_skills: Vec<UserInstalledSkill>,
    archived_user_installed_skills: Vec<UserInstalledSkill>,
    standard_paths: Vec<String>,
    source_dirs: Vec<String>,
    extra_skill_dirs: Vec<String>,
    source_warnings: Vec<String>,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UserInstalledSkill {
    id: String,
    source_dir: Option<String>,
    state_id: Option<String>,
    name: String,
    description: Option<String>,
    source_repo: Option<String>,
    frontmatter: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserInstalledSkillRequest {
    target: AgentTargetId,
    #[serde(default)]
    source_dir: Option<String>,
    skill_id: String,
    #[serde(default)]
    archived: bool,
}

#[derive(Debug, Default)]
struct InstalledSkillsInventory {
    managed_skill_ids: Vec<String>,
    custom_skill_ids: Vec<String>,
    user_installed_skills: Vec<UserInstalledSkill>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomSkill {
    id: String,
    name: String,
    description: Option<String>,
    markdown: String,
    references: Vec<CustomSkillReference>,
    #[serde(default)]
    metadata: Option<CustomSkillMetadata>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomSkillMetadata {
    source_repo: String,
    source_path: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    required_app: String,
    #[serde(default)]
    license: String,
    #[serde(default)]
    i18n: HashMap<String, CustomSkillTranslation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CustomSkillTranslation {
    description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomSkillReference {
    name: String,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PickedCustomSkillReference {
    path: String,
    name: String,
    size_bytes: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveCustomSkillRequest {
    #[serde(default)]
    id: Option<String>,
    name: String,
    #[serde(default)]
    description: String,
    markdown: String,
    #[serde(default)]
    reference_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UserSkillState {
    #[serde(default)]
    source_identity_version: u32,
    #[serde(default)]
    notes: HashMap<String, String>,
    #[serde(default)]
    favorite_skill_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    classifications: HashMap<String, SkillClassification>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
struct SkillClassification {
    tags: Vec<String>,
    apps: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallSkillResult {
    skill_id: String,
    installed: bool,
    skills_dir: String,
    skill_dir: String,
    message: String,
}

#[tauri::command]
async fn get_user_skill_state(app: AppHandle) -> Result<UserSkillState, String> {
    read_user_skill_state(&app).await
}

#[tauri::command]
async fn save_skill_note(
    app: AppHandle,
    skill_id: String,
    note: String,
) -> Result<UserSkillState, String> {
    let _write_guard = USER_SKILL_STATE_WRITE_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    let mut state = read_user_skill_state(&app).await?;
    update_user_skill_note(&mut state, &skill_id, &note)?;
    write_user_skill_state(&app, &state).await?;
    Ok(state)
}

#[tauri::command]
async fn set_skill_favorite(
    app: AppHandle,
    skill_id: String,
    favorite: bool,
) -> Result<UserSkillState, String> {
    let _write_guard = USER_SKILL_STATE_WRITE_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    let mut state = read_user_skill_state(&app).await?;
    update_user_skill_favorite(&mut state, &skill_id, favorite)?;
    write_user_skill_state(&app, &state).await?;
    Ok(state)
}

#[tauri::command]
async fn set_skill_classification(
    app: AppHandle,
    skill_id: String,
    classification: Option<SkillClassification>,
) -> Result<UserSkillState, String> {
    let _write_guard = USER_SKILL_STATE_WRITE_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    let mut state = read_user_skill_state(&app).await?;
    update_skill_classification(&mut state, &skill_id, classification)?;
    write_user_skill_state(&app, &state).await?;
    Ok(state)
}

fn update_skill_classification(
    state: &mut UserSkillState,
    skill_id: &str,
    classification: Option<SkillClassification>,
) -> Result<(), String> {
    let id = validate_user_skill_id(skill_id)?;
    if let Some(mut value) = classification {
        for labels in [&mut value.tags, &mut value.apps] {
            if labels.len() > 12 {
                return Err("Use at most 12 tags and 12 apps.".into());
            }
            let mut seen = HashSet::new();
            for label in labels.iter_mut() {
                *label = label.trim().to_string();
                if label.chars().count() > 64 || label.chars().any(char::is_control) {
                    return Err("Each tag or app must be at most 64 characters on one line.".into());
                }
            }
            labels.retain(|label| !label.is_empty() && seen.insert(label.to_lowercase()));
        }
        state.classifications.insert(id, value);
    } else {
        state.classifications.remove(&id);
    }
    Ok(())
}

#[tauri::command]
async fn get_user_installed_skill_markdown(
    app: AppHandle,
    request: UserInstalledSkillRequest,
) -> Result<String, String> {
    let skill_dir = resolve_user_installed_skill_dir(
        &app,
        request.target,
        &request.skill_id,
        request.archived,
        request.source_dir.as_deref(),
    )
    .await?;
    tokio::task::spawn_blocking(move || read_user_installed_skill_markdown(&skill_dir))
        .await
        .map_err(|error| format!("Could not read user-installed skill markdown: {error}"))?
}

#[tauri::command]
async fn open_user_installed_skill_dir(
    app: AppHandle,
    request: UserInstalledSkillRequest,
) -> Result<(), String> {
    let skill_dir = resolve_user_installed_skill_dir(
        &app,
        request.target,
        &request.skill_id,
        request.archived,
        request.source_dir.as_deref(),
    )
    .await?;
    open_path_in_file_manager(skill_dir).await
}

#[tauri::command]
async fn open_installed_skill_dir(
    app: AppHandle,
    target: AgentTargetId,
    skill_id: String,
) -> Result<(), String> {
    let skills_dir = resolve_agent_target_dir(&app, target)
        .await?
        .ok_or_else(|| format!("{} skills directory was not found.", target.label()))?;
    let skill_dir =
        tokio::task::spawn_blocking(move || managed_skill_directory(&skills_dir, &skill_id))
            .await
            .map_err(|error| format!("Could not inspect installed skill: {error}"))??;

    open_path_in_file_manager(skill_dir).await
}

#[tauri::command]
async fn archive_user_installed_skill(
    app: AppHandle,
    request: UserInstalledSkillRequest,
) -> Result<CodexSkillsState, String> {
    if request.archived {
        return Err("The user-installed skill is already archived.".to_string());
    }
    let skills_dir =
        resolve_user_source_dir(&app, request.target, request.source_dir.as_deref()).await?;
    let skill_id = request.skill_id;
    let source_aware = request.source_dir.is_some();
    tokio::task::spawn_blocking(move || {
        if source_aware {
            archive_skill_instance(&skills_dir, &skill_id, true)
        } else {
            archive_user_skill(&skills_dir, &skill_id)
        }
    })
    .await
    .map_err(|error| format!("Could not archive user-installed skill: {error}"))??;
    agent_target_state(&app, request.target).await
}

#[tauri::command]
async fn restore_user_installed_skill(
    app: AppHandle,
    request: UserInstalledSkillRequest,
) -> Result<CodexSkillsState, String> {
    if !request.archived {
        return Err("The user-installed skill is not archived.".to_string());
    }
    let skills_dir =
        resolve_user_source_dir(&app, request.target, request.source_dir.as_deref()).await?;
    let skill_id = request.skill_id;
    tokio::task::spawn_blocking(move || restore_user_skill(&skills_dir, &skill_id))
        .await
        .map_err(|error| format!("Could not restore user-installed skill: {error}"))??;
    agent_target_state(&app, request.target).await
}

#[tauri::command]
async fn list_custom_skills(app: AppHandle) -> Result<Vec<CustomSkill>, String> {
    let root = custom_skills_path(&app)?;
    tokio::task::spawn_blocking(move || bundled_skills::list(&root))
        .await
        .map_err(|error| format!("Could not read custom skills: {error}"))?
}

#[tauri::command]
async fn pick_custom_skill_markdown() -> Result<Option<CustomSkill>, String> {
    tokio::task::spawn_blocking(move || {
        let selected = rfd::FileDialog::new()
            .set_title("Import a Markdown skill")
            .add_filter("Markdown", &["md", "markdown"])
            .pick_file();
        selected
            .map(|path| read_custom_skill_import(&path))
            .transpose()
    })
    .await
    .map_err(|error| format!("Could not open Markdown file picker: {error}"))?
}

#[tauri::command]
async fn pick_custom_skill_references() -> Result<Vec<PickedCustomSkillReference>, String> {
    tokio::task::spawn_blocking(move || {
        let selected = rfd::FileDialog::new()
            .set_title("Add reference files")
            .pick_files()
            .unwrap_or_default();
        inspect_picked_custom_skill_references(&selected)
    })
    .await
    .map_err(|error| format!("Could not open reference file picker: {error}"))?
}

#[tauri::command]
async fn save_custom_skill(
    app: AppHandle,
    request: SaveCustomSkillRequest,
) -> Result<CustomSkill, String> {
    let root = custom_skills_path(&app)?;
    let (id, markdown) = prepare_custom_skill_save(&root, &request)?;
    let skill_dir = safe_child_path(&root, std::slice::from_ref(&id))?;
    let root_for_task = root.clone();
    let skill_dir_for_task = skill_dir.clone();
    let reference_paths = request
        .reference_paths
        .iter()
        .map(PathBuf::from)
        .collect::<Vec<_>>();
    tokio::task::spawn_blocking(move || {
        ensure_custom_skill_destination(&root_for_task, &skill_dir_for_task)?;
        store_custom_skill_references(&skill_dir_for_task, &reference_paths)
    })
    .await
    .map_err(|error| format!("Could not prepare custom skill storage: {error}"))??;
    let markdown_path = skill_dir.join("SKILL.md");
    atomic_write(&markdown_path, markdown.as_bytes()).await?;
    if bundled_skills::contains(&id)? {
        return bundled_skills::read(&root, &id);
    }
    read_custom_skill(&skill_dir, &id)
}

#[tauri::command]
async fn delete_custom_skill(app: AppHandle, skill_id: String) -> Result<(), String> {
    let safe_id = validate_custom_skill_id(&skill_id)?;
    let custom_root = custom_skills_path(&app)?;
    let skill_dir = safe_child_path(&custom_root, std::slice::from_ref(&safe_id))?;
    let install_id = custom_skill_install_id(&safe_id);
    let settings = read_agent_targets_settings(&app).await?;
    let mut seen_skills_dirs = HashSet::new();
    let mut installations = Vec::new();

    for target in ALL_AGENT_TARGET_IDS {
        let target_settings = settings.get(target);
        if target_settings.disconnected_destination.is_some() {
            continue;
        }
        let configured = target_settings
            .skills_dir
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(PathBuf::from);
        let skills_dir = configured
            .into_iter()
            .chain(agent_skills_dir_candidates(target))
            .find(|path| {
                path.is_dir() && !agent_skill_roots::is_source_disconnected(target_settings, path)
            });
        let Some(skills_dir) = skills_dir else {
            continue;
        };
        let dedupe_key = skills_dir.to_string_lossy().to_lowercase();
        if seen_skills_dirs.insert(dedupe_key) {
            installations.push(skill_install_directory(&skills_dir, &install_id)?);
        }
    }

    tokio::task::spawn_blocking(move || {
        if bundled_skills::contains(&safe_id)? {
            return bundled_skills::delete(&custom_root, &safe_id, &installations);
        }
        delete_custom_skill_storage(
            &custom_root,
            &skill_dir,
            &safe_id,
            &install_id,
            &installations,
        )
    })
    .await
    .map_err(|error| format!("Could not delete custom skill: {error}"))?
}

#[tauri::command]
async fn install_custom_skill_for_target(
    app: AppHandle,
    target: AgentTargetId,
    skill_id: String,
) -> Result<InstallSkillResult, String> {
    let skills_dir = resolve_agent_target_dir(&app, target)
        .await?
        .ok_or_else(|| {
            format!(
                "{} skills directory was not found. Choose its location first.",
                target.label()
            )
        })?;
    let custom_root = custom_skills_path(&app)?;
    let safe_id = validate_custom_skill_id(&skill_id)?;
    let source = safe_child_path(&custom_root, std::slice::from_ref(&safe_id))?;
    let install_id = custom_skill_install_id(&safe_id);
    let destination = skill_install_directory(&skills_dir, &install_id)?;
    let source_for_task = source.clone();
    let destination_for_task = destination.clone();
    let install_id_for_task = install_id.clone();
    tokio::task::spawn_blocking(move || {
        if bundled_skills::contains(&skill_id)? {
            return bundled_skills::install(&custom_root, &skill_id, &destination_for_task);
        }
        install_custom_skill_directory(
            &source_for_task,
            &destination_for_task,
            &install_id_for_task,
        )
    })
    .await
    .map_err(|error| format!("Could not install custom skill: {error}"))??;

    Ok(InstallSkillResult {
        skill_id: safe_id,
        installed: true,
        skills_dir: skills_dir.to_string_lossy().to_string(),
        skill_dir: destination.to_string_lossy().to_string(),
        message: format!("Custom skill installed into {} skills.", target.label()),
    })
}

#[tauri::command]
async fn uninstall_custom_skill_for_target(
    app: AppHandle,
    target: AgentTargetId,
    skill_id: String,
) -> Result<InstallSkillResult, String> {
    let skills_dir = resolve_agent_target_dir(&app, target)
        .await?
        .ok_or_else(|| {
            format!(
                "{} skills directory was not found. Choose its location first.",
                target.label()
            )
        })?;
    let safe_id = validate_custom_skill_id(&skill_id)?;
    let install_id = custom_skill_install_id(&safe_id);
    let destination = skill_install_directory(&skills_dir, &install_id)?;
    let destination_for_task = destination.clone();
    let install_id_for_task = install_id.clone();
    tokio::task::spawn_blocking(move || {
        validate_owned_skill_source(
            &destination_for_task,
            &install_id_for_task,
            SKILL_OWNERSHIP_SOURCE_CUSTOM,
        )?;
        remove_owned_skill_directory(&destination_for_task, &install_id_for_task)
    })
    .await
    .map_err(|error| format!("Could not remove custom skill: {error}"))??;

    Ok(InstallSkillResult {
        skill_id: safe_id,
        installed: false,
        skills_dir: skills_dir.to_string_lossy().to_string(),
        skill_dir: destination.to_string_lossy().to_string(),
        message: format!("Custom skill removed from {} skills.", target.label()),
    })
}

#[tauri::command]
async fn open_custom_skill_dir(app: AppHandle, skill_id: String) -> Result<(), String> {
    let safe_id = validate_custom_skill_id(&skill_id)?;
    if bundled_skills::contains(&safe_id)? {
        let root = custom_skills_path(&app)?;
        let path = tokio::task::spawn_blocking(move || bundled_skills::export(&root, &safe_id))
            .await
            .map_err(|error| error.to_string())??;
        return open_path_in_file_manager(path).await;
    }
    let skill_dir = safe_child_path(&custom_skills_path(&app)?, std::slice::from_ref(&safe_id))?;
    read_custom_skill(&skill_dir, &safe_id)?;
    open_path_in_file_manager(skill_dir).await
}

#[tauri::command]
async fn get_codex_skills_state(app: AppHandle) -> Result<CodexSkillsState, String> {
    agent_target_state(&app, AgentTargetId::Codex).await
}

#[tauri::command]
async fn get_agent_target_state(
    app: AppHandle,
    target: AgentTargetId,
) -> Result<CodexSkillsState, String> {
    agent_target_state(&app, target).await
}

#[tauri::command]
async fn select_agent_target_dir(
    app: AppHandle,
    target: AgentTargetId,
) -> Result<CodexSkillsState, String> {
    select_skills_dir_for_target(app, target).await
}

#[tauri::command]
async fn select_codex_skills_dir(app: AppHandle) -> Result<CodexSkillsState, String> {
    select_skills_dir_for_target(app, AgentTargetId::Codex).await
}

#[tauri::command]
async fn open_codex_skills_dir(app: AppHandle) -> Result<(), String> {
    open_agent_target_dir(app, AgentTargetId::Codex).await
}

#[tauri::command]
async fn open_agent_target_dir(app: AppHandle, target: AgentTargetId) -> Result<(), String> {
    let skills_dir = resolve_agent_target_dir(&app, target)
        .await?
        .ok_or_else(|| {
            format!(
                "{} skills directory was not found. Choose its location first.",
                target.label()
            )
        })?;

    open_path_in_file_manager(skills_dir).await
}

fn validate_markdown_external_url(raw: &str) -> Result<Url, String> {
    let url =
        Url::parse(raw.trim()).map_err(|error| format!("External URL is invalid: {error}"))?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("External URL must be an HTTPS URL without credentials.".to_string());
    }

    Ok(url)
}

#[tauri::command]
async fn open_markdown_external_link(url: String) -> Result<(), String> {
    let url = validate_markdown_external_url(&url)?;
    open_url_in_browser(url.to_string()).await
}

async fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| format!("Could not serialize settings: {error}"))?;
    atomic_write(path, &bytes).await
}

fn app_data_path(_app: &AppHandle) -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not locate the portable executable: {error}"))?;
    let root = executable
        .parent()
        .ok_or_else(|| "The portable executable has no parent directory.".to_string())?;
    let data = root.join("Data");
    std_fs::create_dir_all(&data).map_err(|error| {
        format!(
            "Could not write portable data to {}: {error}",
            data.display()
        )
    })?;
    Ok(data)
}

fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .eq_ignore_ascii_case(&right.to_string_lossy())
}

fn codex_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_path(app)?.join("codex-settings.json"))
}

fn agent_targets_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_path(app)?.join("agent-targets.json"))
}

fn user_skill_state_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_path(app)?.join(USER_SKILL_STATE_FILE_NAME))
}

fn custom_skills_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_path(app)?.join(CUSTOM_SKILLS_DIR_NAME))
}

async fn read_user_skill_state_path(path: &PathBuf) -> Result<UserSkillState, String> {
    match fs::read(path).await {
        Ok(bytes) => {
            let mut state = serde_json::from_slice::<UserSkillState>(&bytes)
                .map_err(|error| format!("Could not parse user skill state: {error}"))?;
            normalize_user_skill_state(&mut state);
            Ok(state)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(UserSkillState::default()),
        Err(error) => Err(format!("Could not read user skill state: {error}")),
    }
}

async fn read_user_skill_state(app: &AppHandle) -> Result<UserSkillState, String> {
    let mut state = read_user_skill_state_path(&user_skill_state_path(app)?).await?;
    // Reading never rewrites existing annotations. Persist compatibility aliases only
    // together with an explicit note/favorite edit, retaining all legacy keys.
    agent_skill_roots::expand_legacy_annotations(app, &mut state).await?;
    Ok(state)
}

async fn write_user_skill_state_path(path: &Path, state: &UserSkillState) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("Could not create user skill state directory: {error}"))?;
    }
    write_json(path, state).await
}

async fn write_user_skill_state(app: &AppHandle, state: &UserSkillState) -> Result<(), String> {
    write_user_skill_state_path(&user_skill_state_path(app)?, state).await
}

fn normalize_user_skill_state(state: &mut UserSkillState) {
    state.notes.retain(|_, note| {
        !note.trim().is_empty() && note.chars().count() <= MAX_USER_SKILL_NOTE_CHARS
    });
    state.favorite_skill_ids.retain(|id| !id.trim().is_empty());
    state.favorite_skill_ids.sort();
    state.favorite_skill_ids.dedup();
}

fn validate_user_skill_id(skill_id: &str) -> Result<String, String> {
    let trimmed = skill_id.trim();
    if trimmed.is_empty() {
        return Err("Skill id is required.".to_string());
    }
    Ok(trimmed.to_string())
}

fn normalized_user_note(note: &str) -> Result<Option<String>, String> {
    if note.chars().count() > MAX_USER_SKILL_NOTE_CHARS {
        return Err(format!(
            "Skill note is too long. Maximum is {} characters.",
            MAX_USER_SKILL_NOTE_CHARS
        ));
    }

    if note.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(note.to_string()))
    }
}

fn update_user_skill_note(
    state: &mut UserSkillState,
    skill_id: &str,
    note: &str,
) -> Result<(), String> {
    let skill_id = validate_user_skill_id(skill_id)?;
    match normalized_user_note(note)? {
        Some(note) => {
            state.notes.insert(skill_id, note);
        }
        None => {
            state.notes.remove(&skill_id);
        }
    }
    normalize_user_skill_state(state);
    Ok(())
}

fn update_user_skill_favorite(
    state: &mut UserSkillState,
    skill_id: &str,
    favorite: bool,
) -> Result<(), String> {
    let skill_id = validate_user_skill_id(skill_id)?;
    if favorite {
        if !state.favorite_skill_ids.iter().any(|id| id == &skill_id) {
            state.favorite_skill_ids.push(skill_id);
        }
    } else {
        state.favorite_skill_ids.retain(|id| id != &skill_id);
    }
    normalize_user_skill_state(state);
    Ok(())
}

async fn read_codex_settings(app: &AppHandle) -> Result<CodexSettings, String> {
    let path = codex_settings_path(app)?;
    let bytes = match fs::read(path).await {
        Ok(bytes) => bytes,
        Err(_) => return Ok(CodexSettings { skills_dir: None }),
    };

    serde_json::from_slice::<CodexSettings>(&bytes)
        .map_err(|error| format!("Could not parse Codex settings: {error}"))
}

async fn write_codex_settings(app: &AppHandle, settings: &CodexSettings) -> Result<(), String> {
    let path = codex_settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("Could not create Codex settings directory: {error}"))?;
    }
    write_json(&path, settings).await
}

async fn read_agent_targets_settings(app: &AppHandle) -> Result<AgentTargetsSettings, String> {
    let path = agent_targets_settings_path(app)?;
    match fs::read(&path).await {
        Ok(bytes) => serde_json::from_slice::<AgentTargetsSettings>(&bytes)
            .map_err(|error| format!("Could not parse agent target settings: {error}")),
        Err(_) => {
            let mut settings = AgentTargetsSettings::default();
            settings.codex.skills_dir = read_codex_settings(app).await?.skills_dir;
            Ok(settings)
        }
    }
}

async fn lock_agent_target_settings() -> tokio::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await
}

async fn write_agent_targets_settings(
    app: &AppHandle,
    settings: &AgentTargetsSettings,
) -> Result<(), String> {
    let path = agent_targets_settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).await.map_err(|error| {
            format!("Could not create agent target settings directory: {error}")
        })?;
    }
    write_json(&path, settings).await
}

async fn select_skills_dir_for_target(
    app: AppHandle,
    target: AgentTargetId,
) -> Result<CodexSkillsState, String> {
    let title = target.settings_title().to_string();
    let initial_directory = agent_skills_picker_start_dir(target);
    let selected = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title(&title);
        if let Some(path) = initial_directory.as_ref() {
            dialog = dialog.set_directory(path);
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|error| format!("Could not open folder picker: {error}"))?;

    let Some(selected) = selected else {
        return agent_target_state(&app, target).await;
    };

    if target == AgentTargetId::Codex && !is_skills_directory(&selected) {
        return Ok(agent_target_not_found_state(
            target,
            "Select the Codex skills directory named skills, not the Codex home directory."
                .to_string(),
        ));
    }

    let skills_dir = normalize_agent_skills_dir(target, &selected);
    fs::create_dir_all(&skills_dir)
        .await
        .map_err(|error| format!("Could not create skills directory: {error}"))?;

    let _guard = lock_agent_target_settings().await;
    let mut settings = read_agent_targets_settings(&app).await?;
    agent_skill_roots::reconnect_source(settings.get_mut(target), &skills_dir);
    settings.get_mut(target).disconnected_destination = None;
    settings.get_mut(target).skills_dir = Some(skills_dir.to_string_lossy().to_string());
    write_agent_targets_settings(&app, &settings).await?;

    if target == AgentTargetId::Codex {
        write_codex_settings(
            &app,
            &CodexSettings {
                skills_dir: Some(skills_dir.to_string_lossy().to_string()),
            },
        )
        .await?;
    }

    agent_target_state(&app, target).await
}

async fn agent_target_state(
    app: &AppHandle,
    target: AgentTargetId,
) -> Result<CodexSkillsState, String> {
    let standard_paths = agent_skills_dir_candidates(target)
        .into_iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>();

    let settings = read_agent_targets_settings(app).await?;
    let target_settings = settings.get(target);
    let extra_skill_dirs: Vec<String> = target_settings
        .extra_skill_dirs
        .iter()
        .filter(|path| !agent_skill_roots::is_source_disconnected(target_settings, Path::new(path)))
        .cloned()
        .collect();
    let primary = resolve_agent_target_dir(app, target).await?;
    let (roots, mut source_warnings) = agent_read_dirs(app, target).await?;
    for path in extra_skill_dirs
        .iter()
        .chain(settings.get(target).skills_dir.iter())
    {
        if !agent_skill_roots::is_source_disconnected(target_settings, Path::new(path))
            && !Path::new(path).is_dir()
        {
            source_warnings.push(format!("{path}: folder is unavailable."));
        }
    }
    let source_dirs = roots
        .iter()
        .map(|root| root.to_string_lossy().to_string())
        .collect();
    let mut inventory = if let Some(root) = primary.as_ref() {
        match installed_skills_inventory(root).await {
            Ok(value) => value,
            Err(error) => {
                source_warnings.push(format!("{}: {error}", root.display()));
                InstalledSkillsInventory::default()
            }
        }
    } else {
        InstalledSkillsInventory::default()
    };
    let primary_canonical = primary
        .as_deref()
        .and_then(|path| std_fs::canonicalize(path).ok());
    let mut users = Vec::new();
    let mut archived = Vec::new();
    for root in roots {
        let include_managed = !primary_canonical
            .as_ref()
            .zip(std_fs::canonicalize(&root).ok().as_ref())
            .is_some_and(|(primary, candidate)| same_path(primary, candidate));
        let scan_root = root.clone();
        let result =
            tokio::task::spawn_blocking(move || inspect_user_source(&scan_root, include_managed))
                .await
                .map_err(|error| format!("Could not inspect skill source: {error}"))?;
        match result {
            Ok((active, inactive, warnings)) => {
                users.extend(active);
                archived.extend(inactive);
                source_warnings.extend(warnings);
            }
            Err(error) => source_warnings.push(format!("{}: {error}", root.display())),
        }
    }
    inventory.user_installed_skills = users;
    Ok(CodexSkillsState {
        status: if primary.is_some() || !inventory.user_installed_skills.is_empty() {
            "found"
        } else {
            "not-found"
        }
        .into(),
        target,
        label: target.label().to_string(),
        skills_dir: primary.map(|path| path.to_string_lossy().to_string()),
        installed_skill_ids: inventory.managed_skill_ids,
        custom_skill_ids: inventory.custom_skill_ids,
        user_installed_skills: inventory.user_installed_skills,
        archived_user_installed_skills: archived,
        standard_paths,
        source_dirs,
        extra_skill_dirs,
        source_warnings,
        message: format!("{} skills sources inspected.", target.label()),
    })
}

fn agent_target_not_found_state(target: AgentTargetId, message: String) -> CodexSkillsState {
    let standard_paths = agent_skills_dir_candidates(target)
        .into_iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>();

    CodexSkillsState {
        status: "not-found".to_string(),
        target,
        label: target.label().to_string(),
        skills_dir: None,
        installed_skill_ids: Vec::new(),
        custom_skill_ids: Vec::new(),
        user_installed_skills: Vec::new(),
        archived_user_installed_skills: Vec::new(),
        standard_paths,
        source_dirs: Vec::new(),
        extra_skill_dirs: Vec::new(),
        source_warnings: Vec::new(),
        message,
    }
}

async fn open_path_in_file_manager(path: PathBuf) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let mut command = Command::new("explorer.exe");
        command.arg(&path);

        command
            .spawn()
            .map_err(|error| format!("Could not open folder: {error}"))?;

        Ok(())
    })
    .await
    .map_err(|error| format!("Could not open folder: {error}"))?
}

async fn open_url_in_browser(url: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || open_url_in_browser_blocking(&url))
        .await
        .map_err(|error| format!("Could not open browser: {error}"))?
}

fn open_url_in_browser_blocking(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let target: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;

    if result <= 32 {
        return Err(format!("ShellExecuteW failed with code {result}"));
    }

    Ok(())
}

async fn resolve_agent_target_dir(
    app: &AppHandle,
    target: AgentTargetId,
) -> Result<Option<PathBuf>, String> {
    let settings = read_agent_targets_settings(app).await?;
    Ok(agent_skill_roots::installation_destination(
        settings.get(target),
        agent_skills_dir_candidates(target),
    ))
}

fn agent_skills_dir_candidates(target: AgentTargetId) -> Vec<PathBuf> {
    agent_skill_roots::global_roots(
        target,
        user_home_dir().as_deref(),
        &std::env::vars().collect(),
    )
}

fn agent_skills_picker_start_dir(target: AgentTargetId) -> Option<PathBuf> {
    let candidates = agent_skills_dir_candidates(target);
    if let Some(existing_skills_dir) = candidates.iter().find(|path| path.is_dir()) {
        return Some(existing_skills_dir.clone());
    }

    candidates
        .iter()
        .filter_map(|path| path.parent())
        .find(|parent| parent.is_dir())
        .map(Path::to_path_buf)
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var("HOME")
        .ok()
        .or_else(|| std::env::var("USERPROFILE").ok())
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

fn normalize_agent_skills_dir(target: AgentTargetId, path: &Path) -> PathBuf {
    match target {
        AgentTargetId::Codex => path.to_path_buf(),
        AgentTargetId::Claude
        | AgentTargetId::Cursor
        | AgentTargetId::GitHubCopilot
        | AgentTargetId::OpenCode
        | AgentTargetId::Antigravity
        | AgentTargetId::Other => path.to_path_buf(),
    }
}

fn is_skills_directory(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("skills"))
}

fn dedupe_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut deduped = Vec::new();
    for path in paths {
        if !deduped.iter().any(|existing| existing == &path) {
            deduped.push(path);
        }
    }
    deduped
}

fn validate_custom_skill_id(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > 80
        || value.starts_with('-')
        || value.ends_with('-')
        || !value.chars().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
        })
    {
        return Err("Custom skill identifier is invalid.".to_string());
    }
    validate_windows_path_component(value)?;
    Ok(value.to_string())
}

fn custom_skill_slug(name: &str) -> String {
    let mut slug = String::new();
    let mut previous_dash = false;
    for character in name.trim().chars() {
        if character.is_ascii_alphanumeric() {
            slug.push(character.to_ascii_lowercase());
            previous_dash = false;
        } else if !previous_dash && !slug.is_empty() {
            slug.push('-');
            previous_dash = true;
        }
        if slug.len() >= 64 {
            break;
        }
    }
    slug.trim_matches('-').to_string()
}

fn unique_custom_skill_id(root: &Path, name: &str) -> String {
    let mut base = custom_skill_slug(name);
    if base.is_empty() {
        base = format!("skill-{}", &Uuid::new_v4().simple().to_string()[..8]);
    }
    let occupied = |id: &str| {
        if bundled_skills::contains(id).unwrap_or(true) {
            return true;
        }
        root.join(id).exists()
    };
    if !occupied(&base) {
        return base;
    }
    for suffix in 2..=9999 {
        let candidate = format!("{base}-{suffix}");
        if !occupied(&candidate) {
            return candidate;
        }
    }
    format!("{base}-{}", &Uuid::new_v4().simple().to_string()[..8])
}

fn validate_custom_skill_fields(
    name: &str,
    description: &str,
    markdown: &str,
) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_CUSTOM_SKILL_NAME_CHARS {
        return Err(format!(
            "Custom skill name must contain 1 to {MAX_CUSTOM_SKILL_NAME_CHARS} characters."
        ));
    }
    if description.trim().chars().count() > MAX_CUSTOM_SKILL_DESCRIPTION_CHARS {
        return Err(format!(
            "Custom skill description cannot exceed {MAX_CUSTOM_SKILL_DESCRIPTION_CHARS} characters."
        ));
    }
    if markdown.len() as u64 > MAX_SKILL_MARKDOWN_BYTES {
        return Err("Custom skill Markdown is too large.".to_string());
    }
    if markdown.contains('\0') {
        return Err("Custom skill Markdown contains an invalid null character.".to_string());
    }
    let (_, body) = split_user_skill_frontmatter(markdown);
    if body.trim().is_empty() {
        return Err("Custom skill Markdown cannot be empty.".to_string());
    }
    Ok(())
}

fn canonical_custom_skill_markdown(
    name: &str,
    description: &str,
    markdown: &str,
) -> Result<String, String> {
    validate_custom_skill_fields(name, description, markdown)?;
    let (_, body) = split_user_skill_frontmatter(markdown.trim_start_matches('\u{feff}'));
    let name = serde_json::to_string(name.trim())
        .map_err(|error| format!("Could not encode custom skill name: {error}"))?;
    let description = description.trim();
    let mut frontmatter = format!("---\nname: {name}\n");
    if !description.is_empty() {
        let description = serde_json::to_string(description)
            .map_err(|error| format!("Could not encode custom skill description: {error}"))?;
        frontmatter.push_str(&format!("description: {description}\n"));
    }
    frontmatter.push_str("---\n\n");
    frontmatter.push_str(body.trim());
    frontmatter.push('\n');
    if frontmatter.len() as u64 > MAX_SKILL_MARKDOWN_BYTES {
        return Err("Custom skill Markdown is too large.".to_string());
    }
    Ok(frontmatter)
}

fn prepare_custom_skill_save(
    root: &Path,
    request: &SaveCustomSkillRequest,
) -> Result<(String, String), String> {
    let id = match request.id.as_deref() {
        Some(value) => validate_custom_skill_id(value)?,
        None => unique_custom_skill_id(root, &request.name),
    };
    let markdown =
        canonical_custom_skill_markdown(&request.name, &request.description, &request.markdown)?;
    Ok((id, markdown))
}

fn ensure_custom_skill_destination(root: &Path, skill_dir: &Path) -> Result<(), String> {
    match std_fs::symlink_metadata(root) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err("Custom skills storage is unavailable.".to_string())
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std_fs::create_dir(root)
                .map_err(|error| format!("Could not create custom skills storage: {error}"))?;
        }
        Err(error) => return Err(format!("Could not inspect custom skills storage: {error}")),
    }
    match std_fs::symlink_metadata(skill_dir) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err("Custom skill storage is unavailable.".to_string())
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => std_fs::create_dir(skill_dir)
            .map_err(|error| format!("Could not create custom skill storage: {error}")),
        Err(error) => Err(format!("Could not inspect custom skill storage: {error}")),
    }
}

fn custom_skill_reference_file(path: &Path) -> Result<(String, u64), String> {
    let metadata = std_fs::symlink_metadata(path)
        .map_err(|error| format!("Could not inspect reference file: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("The selected reference must be a regular file.".to_string());
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "The reference file name is not valid UTF-8.".to_string())?
        .to_string();
    validate_windows_path_component(&name)
        .map_err(|_| "The reference file name is not valid on Windows.".to_string())?;
    Ok((name, metadata.len()))
}

fn inspect_picked_custom_skill_references(
    paths: &[PathBuf],
) -> Result<Vec<PickedCustomSkillReference>, String> {
    let mut names = HashSet::new();
    let mut references = Vec::with_capacity(paths.len());
    for path in paths {
        let (name, size_bytes) = custom_skill_reference_file(path)?;
        if !names.insert(name.to_ascii_lowercase()) {
            return Err(format!("Reference file names must be unique: {name}"));
        }
        let selected_path = path
            .to_str()
            .ok_or_else(|| "The reference file path is not valid UTF-8.".to_string())?
            .to_string();
        references.push(PickedCustomSkillReference {
            path: selected_path,
            name,
            size_bytes,
        });
    }
    Ok(references)
}

fn read_custom_skill_reference_paths(
    skill_dir: &Path,
) -> Result<Vec<(CustomSkillReference, PathBuf)>, String> {
    let references_dir = skill_dir.join(CUSTOM_SKILL_REFERENCES_DIR_NAME);
    let metadata = match std_fs::symlink_metadata(&references_dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(format!(
                "Could not inspect custom skill references: {error}"
            ))
        }
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("Custom skill references storage is unavailable.".to_string());
    }

    let mut names = HashSet::new();
    let mut references = Vec::new();
    for entry in std_fs::read_dir(&references_dir)
        .map_err(|error| format!("Could not read custom skill references: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read reference file: {error}"))?;
        let path = entry.path();
        let (name, size_bytes) = custom_skill_reference_file(&path)?;
        if !names.insert(name.to_ascii_lowercase()) {
            return Err(format!(
                "Custom skill reference names must be unique: {name}"
            ));
        }
        references.push((CustomSkillReference { name, size_bytes }, path));
    }
    references.sort_by(|first, second| {
        first
            .0
            .name
            .to_ascii_lowercase()
            .cmp(&second.0.name.to_ascii_lowercase())
    });
    Ok(references)
}

fn copy_custom_skill_reference(source: &Path, destination: &Path) -> Result<(), String> {
    let (_, expected_bytes) = custom_skill_reference_file(source)?;
    let input = std_fs::File::open(source)
        .map_err(|error| format!("Could not open reference file: {error}"))?;
    let opened_metadata = input
        .metadata()
        .map_err(|error| format!("Could not inspect opened reference file: {error}"))?;
    if !opened_metadata.is_file() || opened_metadata.len() != expected_bytes {
        return Err("The selected reference changed while it was being added.".to_string());
    }
    let mut output = std_fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| format!("Could not create reference file: {error}"))?;
    let copied = io::copy(
        &mut input.take(expected_bytes.saturating_add(1)),
        &mut output,
    )
    .map_err(|error| format!("Could not copy reference file: {error}"))?;
    if copied != expected_bytes {
        let _ = std_fs::remove_file(destination);
        return Err("The selected reference changed while it was being added.".to_string());
    }
    output
        .sync_all()
        .map_err(|error| format!("Could not finalize reference file: {error}"))
}

fn store_custom_skill_references(skill_dir: &Path, paths: &[PathBuf]) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let picked = inspect_picked_custom_skill_references(paths)?;
    let existing = read_custom_skill_reference_paths(skill_dir)?;

    let mut existing_names = existing
        .iter()
        .map(|(reference, _)| reference.name.to_ascii_lowercase())
        .collect::<HashSet<_>>();
    for reference in &picked {
        if !existing_names.insert(reference.name.to_ascii_lowercase()) {
            return Err(format!(
                "A reference named {} already exists.",
                reference.name
            ));
        }
    }

    let references_dir = skill_dir.join(CUSTOM_SKILL_REFERENCES_DIR_NAME);
    match std_fs::symlink_metadata(&references_dir) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err("Custom skill references storage is unavailable.".to_string())
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std_fs::create_dir(&references_dir)
                .map_err(|error| format!("Could not create references directory: {error}"))?
        }
        Err(error) => return Err(format!("Could not inspect references directory: {error}")),
    }

    let mut copied_paths = Vec::new();
    for (path, reference) in paths.iter().zip(picked.iter()) {
        let temporary_path = skill_dir.join(format!(".reference-{}.tmp", Uuid::new_v4()));
        let destination = safe_child_path(&references_dir, std::slice::from_ref(&reference.name))?;
        let result = (|| -> Result<(), String> {
            copy_custom_skill_reference(path, &temporary_path)?;
            std_fs::rename(&temporary_path, &destination)
                .map_err(|error| format!("Could not activate reference file: {error}"))?;
            Ok(())
        })();
        let _ = std_fs::remove_file(&temporary_path);
        if let Err(error) = result {
            for copied_path in copied_paths {
                let _ = std_fs::remove_file(copied_path);
            }
            return Err(error);
        }
        copied_paths.push(destination);
    }
    Ok(())
}

fn read_custom_skill(skill_dir: &Path, id: &str) -> Result<CustomSkill, String> {
    let safe_id = validate_custom_skill_id(id)?;
    let metadata = std_fs::symlink_metadata(skill_dir)
        .map_err(|error| format!("Could not inspect custom skill storage: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("Custom skill storage is unavailable.".to_string());
    }
    let parsed = read_user_installed_skill(skill_dir, &safe_id)
        .ok_or_else(|| "Custom skill SKILL.md is missing or invalid.".to_string())?;
    let markdown = read_user_installed_skill_markdown(skill_dir)?;
    let (frontmatter, _) = split_user_skill_frontmatter(&markdown);
    let description =
        user_skill_frontmatter_value(frontmatter, &["description"]).or(parsed.description);
    let references = read_custom_skill_reference_paths(skill_dir)?
        .into_iter()
        .map(|(reference, _)| reference)
        .collect();
    Ok(CustomSkill {
        id: safe_id,
        name: parsed.name,
        description,
        markdown,
        references,
        metadata: None,
    })
}

fn read_custom_skills(root: &Path) -> Result<Vec<CustomSkill>, String> {
    match std_fs::symlink_metadata(root) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err("Custom skills storage is unavailable.".to_string())
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not inspect custom skills storage: {error}")),
    }
    let mut skills = Vec::new();
    for entry in std_fs::read_dir(root)
        .map_err(|error| format!("Could not read custom skills storage: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read custom skill entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect custom skill entry: {error}"))?;
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let Some(id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if let Ok(skill) = read_custom_skill(&entry.path(), &id) {
            skills.push(skill);
        }
    }
    skills.sort_by(|first, second| {
        first
            .name
            .to_ascii_lowercase()
            .cmp(&second.name.to_ascii_lowercase())
            .then_with(|| first.id.cmp(&second.id))
    });
    Ok(skills)
}

fn ensure_directory_tree_has_no_symlinks(root: &Path) -> Result<(), String> {
    let metadata = std_fs::symlink_metadata(root)
        .map_err(|error| format!("Could not inspect custom skill storage: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("Custom skill storage is not a regular directory.".to_string());
    }

    for entry in std_fs::read_dir(root)
        .map_err(|error| format!("Could not inspect custom skill storage: {error}"))?
    {
        let entry =
            entry.map_err(|error| format!("Could not inspect custom skill entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect custom skill entry: {error}"))?;
        if file_type.is_symlink() {
            return Err(
                "Custom skill storage contains a symbolic link and cannot be deleted safely."
                    .to_string(),
            );
        }
        if file_type.is_dir() {
            ensure_directory_tree_has_no_symlinks(&entry.path())?;
        }
    }

    Ok(())
}

fn delete_custom_skill_storage(
    custom_root: &Path,
    skill_dir: &Path,
    skill_id: &str,
    install_id: &str,
    installations: &[PathBuf],
) -> Result<(), String> {
    let root_metadata = std_fs::symlink_metadata(custom_root)
        .map_err(|error| format!("Could not inspect custom skills storage: {error}"))?;
    if root_metadata.file_type().is_symlink() || !root_metadata.is_dir() {
        return Err("Custom skills storage is not a regular directory.".to_string());
    }
    read_custom_skill(skill_dir, skill_id)?;
    ensure_directory_tree_has_no_symlinks(skill_dir)?;

    for destination in installations {
        match std_fs::symlink_metadata(destination) {
            Ok(_) => {
                validate_owned_skill_source(
                    destination,
                    install_id,
                    SKILL_OWNERSHIP_SOURCE_CUSTOM,
                )?;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not inspect installed custom skill: {error}")),
        }
    }

    for destination in installations {
        remove_owned_skill_directory(destination, install_id)?;
    }
    std_fs::remove_dir_all(skill_dir)
        .map_err(|error| format!("Could not delete custom skill storage: {error}"))
}

fn read_custom_skill_import(path: &Path) -> Result<CustomSkill, String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    if !matches!(extension.as_deref(), Some("md" | "markdown")) {
        return Err("Choose a .md or .markdown file.".to_string());
    }
    let metadata = std_fs::symlink_metadata(path)
        .map_err(|error| format!("Could not inspect Markdown file: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("The selected Markdown file is unavailable.".to_string());
    }
    if metadata.len() > MAX_SKILL_MARKDOWN_BYTES {
        return Err("The selected Markdown file is too large.".to_string());
    }
    let markdown = std_fs::read_to_string(path)
        .map_err(|error| format!("Could not read Markdown as UTF-8: {error}"))?;
    let (frontmatter, body) = split_user_skill_frontmatter(&markdown);
    if body.trim().is_empty() || markdown.contains('\0') {
        return Err("The selected Markdown file does not contain a valid skill body.".to_string());
    }
    let fallback_name = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Custom skill");
    let name = user_skill_frontmatter_value(frontmatter, &["name", "title"])
        .or_else(|| user_skill_heading(body))
        .unwrap_or_else(|| fallback_name.to_string());
    if name.chars().count() > MAX_CUSTOM_SKILL_NAME_CHARS {
        return Err("The imported skill name is too long.".to_string());
    }
    let description =
        user_skill_frontmatter_value(frontmatter, &["description"]).unwrap_or_default();
    if description.chars().count() > MAX_CUSTOM_SKILL_DESCRIPTION_CHARS {
        return Err("The imported skill description is too long.".to_string());
    }
    Ok(CustomSkill {
        id: String::new(),
        name,
        description: (!description.is_empty()).then_some(description),
        markdown,
        references: Vec::new(),
        metadata: None,
    })
}

fn custom_skill_install_id(skill_id: &str) -> String {
    format!("{CUSTOM_SKILL_INSTALL_PREFIX}{skill_id}")
}

async fn installed_skills_inventory(skills_dir: &Path) -> Result<InstalledSkillsInventory, String> {
    let skills_dir = skills_dir.to_path_buf();
    tokio::task::spawn_blocking(move || inspect_installed_skills(&skills_dir))
        .await
        .map_err(|error| format!("Could not inspect installed skills: {error}"))?
}

async fn resolve_user_installed_skill_dir(
    app: &AppHandle,
    target: AgentTargetId,
    skill_id: &str,
    archived: bool,
    source_dir: Option<&str>,
) -> Result<PathBuf, String> {
    let skills_dir = resolve_user_source_dir(app, target, source_dir).await?;
    let skill_id = skill_id.to_string();
    let source_aware = source_dir.is_some();

    tokio::task::spawn_blocking(move || {
        if archived {
            archived_user_installed_skill_dir(&skills_dir, &skill_id)
        } else {
            local_skill_directory(&skills_dir, &skill_id, source_aware)
        }
    })
    .await
    .map_err(|error| format!("Could not inspect user-installed skill: {error}"))?
}

fn user_installed_skill_dir(skills_dir: &Path, skill_id: &str) -> Result<PathBuf, String> {
    local_skill_directory(skills_dir, skill_id, false)
}

fn local_skill_directory(
    skills_dir: &Path,
    skill_id: &str,
    allow_managed: bool,
) -> Result<PathBuf, String> {
    let skill_dir = safe_child_path(skills_dir, &[skill_id.to_string()])?;
    normalized_existing_directory(&skill_dir, "local skill folder")?;
    let metadata = std_fs::symlink_metadata(&skill_dir)
        .map_err(|_| "The user-installed skill folder was not found.".to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("The user-installed skill folder is unavailable.".to_string());
    }
    if !allow_managed
        && validate_owned_skill_directory(&skill_dir, skill_id).is_ok()
        && read_skill_install_manifest(&skill_dir, skill_id).is_ok()
    {
        return Err("This skill is managed by Skillz Vault.".to_string());
    }
    if read_user_installed_skill(&skill_dir, skill_id).is_none() {
        return Err("The user-installed SKILL.md is unavailable.".to_string());
    }

    Ok(skill_dir)
}

fn managed_skill_directory(skills_dir: &Path, skill_id: &str) -> Result<PathBuf, String> {
    let skill_dir = skill_install_directory(skills_dir, skill_id)?;
    validate_owned_skill_source(&skill_dir, skill_id, SKILL_OWNERSHIP_SOURCE_CATALOG)?;
    read_skill_install_manifest(&skill_dir, skill_id)?;
    Ok(skill_dir)
}

fn user_archived_skills_dir(skills_dir: &Path) -> Result<PathBuf, String> {
    let directory_name = skills_dir
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "The skills directory cannot have a user archive.".to_string())?;
    validate_windows_path_component(directory_name)?;
    let archive_name = format!("{USER_ARCHIVED_SKILLS_DIR_PREFIX}{directory_name}");
    validate_windows_path_component(&archive_name)?;
    let parent = skills_dir
        .parent()
        .ok_or_else(|| "The skills directory cannot have a user archive.".to_string())?;
    Ok(parent.join(archive_name))
}

fn user_archive_marker_path(archive_dir: &Path) -> PathBuf {
    archive_dir.join(USER_ARCHIVE_MARKER_FILE_NAME)
}

fn normalized_existing_directory(path: &Path, label: &str) -> Result<PathBuf, String> {
    let metadata = std_fs::symlink_metadata(path)
        .map_err(|error| format!("Could not inspect {label}: {error}"))?;
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    if metadata.file_type().is_symlink()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !metadata.is_dir()
    {
        return Err(format!("The {label} is unavailable."));
    }
    std_fs::canonicalize(path).map_err(|error| format!("Could not resolve {label}: {error}"))
}

fn expected_user_archive_marker(skills_dir: &Path) -> Result<UserArchiveMarker, String> {
    Ok(UserArchiveMarker {
        format_version: USER_ARCHIVE_MARKER_VERSION,
        skills_dir: normalized_existing_directory(skills_dir, "skills directory")?
            .to_string_lossy()
            .to_string(),
    })
}

fn validate_user_archive(skills_dir: &Path, archive_dir: &Path) -> Result<(), String> {
    normalized_existing_directory(archive_dir, "user archive directory")?;
    let marker_path = user_archive_marker_path(archive_dir);
    let metadata = std_fs::symlink_metadata(&marker_path)
        .map_err(|_| "The user archive is not owned by Skillz Vault.".to_string())?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() > MAX_USER_ARCHIVE_MARKER_BYTES
    {
        return Err("The user archive marker is invalid.".to_string());
    }
    let actual: UserArchiveMarker = serde_json::from_slice(
        &std_fs::read(&marker_path)
            .map_err(|error| format!("Could not read user archive marker: {error}"))?,
    )
    .map_err(|_| "The user archive marker is invalid.".to_string())?;
    let expected = expected_user_archive_marker(skills_dir)?;
    if actual.format_version != expected.format_version
        || !actual.skills_dir.eq_ignore_ascii_case(&expected.skills_dir)
    {
        return Err("The user archive belongs to a different skills directory.".to_string());
    }
    Ok(())
}

fn ensure_user_archive(skills_dir: &Path) -> Result<PathBuf, String> {
    let archive_dir = user_archived_skills_dir(skills_dir)?;
    match std_fs::symlink_metadata(&archive_dir) {
        Ok(_) => validate_user_archive(skills_dir, &archive_dir)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            std_fs::create_dir(&archive_dir)
                .map_err(|error| format!("Could not create user archive directory: {error}"))?;
            let marker_path = user_archive_marker_path(&archive_dir);
            let write_result = (|| -> Result<(), String> {
                let marker = expected_user_archive_marker(skills_dir)?;
                let marker_bytes = serde_json::to_vec(&marker)
                    .map_err(|error| format!("Could not encode user archive marker: {error}"))?;
                let mut file = std_fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&marker_path)
                    .map_err(|error| format!("Could not create user archive marker: {error}"))?;
                file.write_all(&marker_bytes)
                    .map_err(|error| format!("Could not write user archive marker: {error}"))?;
                file.sync_all()
                    .map_err(|error| format!("Could not finalize user archive marker: {error}"))
            })();
            if let Err(error) = write_result {
                let _ = std_fs::remove_file(&marker_path);
                let _ = std_fs::remove_dir(&archive_dir);
                return Err(error);
            }
        }
        Err(error) => return Err(format!("Could not inspect user archive directory: {error}")),
    }
    Ok(archive_dir)
}

fn existing_user_archive(skills_dir: &Path) -> Result<Option<PathBuf>, String> {
    let archive_dir = user_archived_skills_dir(skills_dir)?;
    match std_fs::symlink_metadata(&archive_dir) {
        Ok(_) => {
            validate_user_archive(skills_dir, &archive_dir)?;
            Ok(Some(archive_dir))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not inspect user archive directory: {error}")),
    }
}

fn archived_user_installed_skill_dir(skills_dir: &Path, skill_id: &str) -> Result<PathBuf, String> {
    let archive_dir = existing_user_archive(skills_dir)?
        .ok_or_else(|| "The user archive was not found.".to_string())?;
    let skill_dir = safe_child_path(&archive_dir, &[skill_id.to_string()])?;
    let metadata = std_fs::symlink_metadata(&skill_dir)
        .map_err(|_| "The archived user-installed skill folder was not found.".to_string())?;
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    if metadata.file_type().is_symlink()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !metadata.is_dir()
    {
        return Err("The archived user-installed skill folder is unavailable.".to_string());
    }
    if read_user_installed_skill(&skill_dir, skill_id).is_none() {
        return Err("The archived user-installed SKILL.md is unavailable.".to_string());
    }
    Ok(skill_dir)
}

fn archive_user_skill(skills_dir: &Path, skill_id: &str) -> Result<(), String> {
    archive_skill_instance(skills_dir, skill_id, false)
}

fn archive_skill_instance(
    skills_dir: &Path,
    skill_id: &str,
    allow_managed: bool,
) -> Result<(), String> {
    let source = if allow_managed {
        local_skill_directory(skills_dir, skill_id, true)?
    } else {
        user_installed_skill_dir(skills_dir, skill_id)?
    };
    normalized_existing_directory(&source, "user-installed skill folder")?;
    let archive_dir = ensure_user_archive(skills_dir)?;
    let destination = safe_child_path(&archive_dir, &[skill_id.to_string()])?;
    match std_fs::symlink_metadata(&destination) {
        Ok(_) => return Err("An archived skill with this identifier already exists.".to_string()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Could not inspect archived skill destination: {error}"
            ))
        }
    }
    std_fs::rename(&source, &destination)
        .map_err(|error| format!("Could not move user-installed skill into the archive: {error}"))
}

fn restore_user_skill(skills_dir: &Path, skill_id: &str) -> Result<(), String> {
    let source = archived_user_installed_skill_dir(skills_dir, skill_id)?;
    let destination = safe_child_path(skills_dir, &[skill_id.to_string()])?;
    match std_fs::symlink_metadata(&destination) {
        Ok(_) => return Err("An active skill with this identifier already exists.".to_string()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Could not inspect restored skill destination: {error}"
            ))
        }
    }
    std_fs::rename(&source, &destination).map_err(|error| {
        format!("Could not restore user-installed skill from the archive: {error}")
    })
}

fn inspect_archived_user_skills(skills_dir: &Path) -> Result<Vec<UserInstalledSkill>, String> {
    let Some(archive_dir) = existing_user_archive(skills_dir)? else {
        return Ok(Vec::new());
    };
    let mut skills = Vec::new();
    for entry in std_fs::read_dir(&archive_dir)
        .map_err(|error| format!("Could not read user archive directory: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read user archive entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect user archive entry: {error}"))?;
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let Some(id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if normalized_existing_directory(&entry.path(), "archived user skill folder").is_err() {
            continue;
        }
        if let Some(skill) = read_user_installed_skill(&entry.path(), &id) {
            skills.push(skill);
        }
    }
    skills.sort_by(|first, second| {
        first
            .name
            .to_ascii_lowercase()
            .cmp(&second.name.to_ascii_lowercase())
            .then_with(|| first.id.cmp(&second.id))
    });
    Ok(skills)
}

fn inspect_installed_skills(skills_dir: &Path) -> Result<InstalledSkillsInventory, String> {
    let mut inventory = InstalledSkillsInventory::default();
    let entries = std_fs::read_dir(skills_dir)
        .map_err(|error| format!("Could not read skills directory: {error}"))?;

    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read skill entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect skill entry: {error}"))?;
        if !file_type.is_dir() {
            continue;
        }

        let Some(id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let skill_dir = entry.path();
        if normalized_existing_directory(&skill_dir, "skill folder").is_err() {
            continue;
        }

        if validate_owned_skill_directory(&skill_dir, &id).is_ok()
            && read_skill_install_manifest(&skill_dir, &id).is_ok()
        {
            if validate_owned_skill_source(&skill_dir, &id, SKILL_OWNERSHIP_SOURCE_CUSTOM).is_ok() {
                if let Some(custom_id) = id.strip_prefix(CUSTOM_SKILL_INSTALL_PREFIX) {
                    if let Ok(custom_id) = validate_custom_skill_id(custom_id) {
                        inventory.custom_skill_ids.push(custom_id);
                    }
                }
            } else {
                inventory.managed_skill_ids.push(id);
            }
            continue;
        }

        if let Some(skill) = read_user_installed_skill(&skill_dir, &id) {
            inventory.user_installed_skills.push(skill);
        }
    }

    inventory.managed_skill_ids.sort();
    inventory.custom_skill_ids.sort();
    inventory.user_installed_skills.sort_by(|first, second| {
        first
            .name
            .to_ascii_lowercase()
            .cmp(&second.name.to_ascii_lowercase())
            .then_with(|| first.id.cmp(&second.id))
    });
    Ok(inventory)
}

fn read_user_installed_skill(skill_dir: &Path, id: &str) -> Option<UserInstalledSkill> {
    let markdown_path = skill_dir.join("SKILL.md");
    let metadata = std_fs::symlink_metadata(&markdown_path).ok()?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() > MAX_SKILL_MARKDOWN_BYTES
    {
        return None;
    }

    let markdown = std_fs::read_to_string(markdown_path).ok()?;
    let (frontmatter, body) = split_user_skill_frontmatter(&markdown);
    let name = user_skill_frontmatter_value(frontmatter, &["name", "title"])
        .or_else(|| user_skill_heading(body))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| id.to_string());
    let source_repo =
        user_skill_frontmatter_value(frontmatter, &["repository", "repo", "source_repo"])
            .and_then(|value| normalize_user_skill_repository(&value))
            .or_else(|| find_user_skill_repository(&markdown));

    Some(UserInstalledSkill {
        id: id.to_string(),
        source_dir: None,
        state_id: None,
        name,
        description: user_skill_description(frontmatter, body),
        source_repo,
        frontmatter: frontmatter.chars().take(65_536).collect(),
    })
}

fn read_user_installed_skill_markdown(skill_dir: &Path) -> Result<String, String> {
    let markdown_path = skill_dir.join("SKILL.md");
    let metadata = std_fs::symlink_metadata(&markdown_path)
        .map_err(|_| "The user-installed SKILL.md was not found.".to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("The user-installed SKILL.md is unavailable.".to_string());
    }
    if metadata.len() > MAX_SKILL_MARKDOWN_BYTES {
        return Err("The user-installed SKILL.md is too large to display.".to_string());
    }

    std_fs::read_to_string(markdown_path)
        .map_err(|error| format!("Could not read user-installed SKILL.md: {error}"))
}

fn split_user_skill_frontmatter(markdown: &str) -> (&str, &str) {
    let markdown = markdown.trim_start_matches('\u{feff}');
    let Some(rest) = markdown.strip_prefix("---") else {
        return ("", markdown);
    };
    let Some(after_opening_line) = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))
    else {
        return ("", markdown);
    };

    let mut offset = 0;
    for line in after_opening_line.split_inclusive(['\n']) {
        let line_without_newline = line.trim_end_matches(['\r', '\n']);
        if line_without_newline.trim() == "---" {
            return (
                &after_opening_line[..offset],
                &after_opening_line[offset + line.len()..],
            );
        }
        offset += line.len();
    }

    ("", markdown)
}

fn user_skill_frontmatter_value(frontmatter: &str, keys: &[&str]) -> Option<String> {
    let lines = frontmatter.lines().collect::<Vec<_>>();
    for (index, line) in lines.iter().enumerate() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        if keys
            .iter()
            .any(|candidate| key.trim().eq_ignore_ascii_case(candidate))
        {
            let raw_value = value.trim();
            if matches!(raw_value.chars().next(), Some('>' | '|'))
                && raw_value
                    .chars()
                    .skip(1)
                    .all(|character| character.is_ascii_digit() || matches!(character, '+' | '-'))
            {
                let folded = raw_value.starts_with('>');
                if let Some(value) = user_skill_frontmatter_block_value(
                    &lines[index + 1..],
                    line.len() - line.trim_start().len(),
                    folded,
                ) {
                    return Some(value);
                }
                continue;
            }
            if raw_value.starts_with('"') {
                if let Ok(value) = serde_json::from_str::<String>(raw_value) {
                    if !value.trim().is_empty() {
                        return Some(value.trim().to_string());
                    }
                }
            }
            let unquoted_value = raw_value.trim_matches(['\'', '"']).trim();
            if !unquoted_value.is_empty() {
                return Some(unquoted_value.to_string());
            }
        }
    }
    None
}

fn user_skill_frontmatter_block_value(
    lines: &[&str],
    parent_indent: usize,
    folded: bool,
) -> Option<String> {
    let content_indent = lines.iter().find_map(|line| {
        if line.trim().is_empty() {
            return None;
        }
        let indent = line.len() - line.trim_start().len();
        (indent > parent_indent).then_some(indent)
    })?;
    let mut content = Vec::new();

    for line in lines {
        if line.trim().is_empty() {
            content.push(String::new());
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if indent < content_indent {
            break;
        }
        content.push(line[content_indent..].trim_end().to_string());
    }

    while content.last().is_some_and(|line| line.is_empty()) {
        content.pop();
    }
    if content.is_empty() {
        return None;
    }

    let value = if folded {
        let mut paragraphs = Vec::new();
        let mut paragraph = Vec::new();
        for line in content {
            if line.is_empty() {
                if !paragraph.is_empty() {
                    paragraphs.push(paragraph.join(" "));
                    paragraph.clear();
                }
            } else {
                paragraph.push(line);
            }
        }
        if !paragraph.is_empty() {
            paragraphs.push(paragraph.join(" "));
        }
        paragraphs.join("\n")
    } else {
        content.join("\n")
    };

    (!value.trim().is_empty()).then(|| value.trim().to_string())
}

fn user_skill_heading(markdown: &str) -> Option<String> {
    markdown.lines().find_map(|line| {
        let heading = line.trim().strip_prefix("# ")?.trim();
        (!heading.is_empty()).then(|| heading.to_string())
    })
}

fn user_skill_description(frontmatter: &str, markdown: &str) -> Option<String> {
    let text = user_skill_frontmatter_value(frontmatter, &["description"])
        .or_else(|| user_skill_heading(markdown))?;
    let text = text
        .replace("**", "")
        .replace("__", "")
        .replace('`', "")
        .trim()
        .to_string();
    if text.is_empty() {
        return None;
    }

    let mut description = text
        .chars()
        .take(MAX_USER_SKILL_DESCRIPTION_CHARS)
        .collect::<String>();
    if text.chars().count() > MAX_USER_SKILL_DESCRIPTION_CHARS {
        description.push_str("...");
    }
    Some(description)
}

fn find_user_skill_repository(markdown: &str) -> Option<String> {
    markdown
        .split_whitespace()
        .filter(|value| value.contains("github.com/") || value.contains("git@github.com:"))
        .find_map(normalize_user_skill_repository)
}

fn normalize_user_skill_repository(value: &str) -> Option<String> {
    let value = value.trim().trim_matches(|character: char| {
        matches!(
            character,
            '"' | '\'' | '`' | '(' | ')' | '[' | ']' | ',' | '.' | ';'
        )
    });
    let github_url = value
        .strip_prefix("https://github.com/")
        .or_else(|| value.strip_prefix("http://github.com/"))
        .or_else(|| value.strip_prefix("git@github.com:"))
        .or_else(|| value.strip_prefix("ssh://git@github.com/"));
    let repository = github_url.unwrap_or(value).trim_end_matches(".git");
    let mut parts = repository.split('/');
    let owner = parts.next()?;
    let repository_name = parts.next()?;
    if parts.next().is_some()
        || owner.is_empty()
        || repository_name.is_empty()
        || !owner
            .chars()
            .chain(repository_name.chars())
            .all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
            })
    {
        return None;
    }
    Some(format!("{owner}/{repository_name}"))
}

fn is_zip_symlink(entry: &zip::read::ZipFile<'_>) -> bool {
    entry
        .unix_mode()
        .map(|mode| (mode & 0o170000) == 0o120000)
        .unwrap_or(false)
}

fn install_custom_skill_directory(
    source_dir: &Path,
    destination: &Path,
    install_id: &str,
) -> Result<(), String> {
    let source_dir_metadata = std_fs::symlink_metadata(source_dir)
        .map_err(|error| format!("Could not inspect custom skill storage: {error}"))?;
    if source_dir_metadata.file_type().is_symlink() || !source_dir_metadata.is_dir() {
        return Err("Custom skill source is unavailable.".to_string());
    }
    let source = source_dir.join("SKILL.md");
    let source_metadata = std_fs::symlink_metadata(&source)
        .map_err(|error| format!("Could not inspect custom skill source: {error}"))?;
    if source_metadata.file_type().is_symlink()
        || !source_metadata.is_file()
        || source_metadata.len() > MAX_SKILL_MARKDOWN_BYTES
    {
        return Err("Custom skill source is unavailable.".to_string());
    }
    let markdown = std_fs::read_to_string(&source)
        .map_err(|error| format!("Could not read custom skill source: {error}"))?;
    let (frontmatter, body) = split_user_skill_frontmatter(&markdown);
    let name = user_skill_frontmatter_value(frontmatter, &["name", "title"])
        .ok_or_else(|| "Custom skill name is missing.".to_string())?;
    let description =
        user_skill_frontmatter_value(frontmatter, &["description"]).unwrap_or_default();
    validate_custom_skill_fields(&name, &description, body)?;
    let references = read_custom_skill_reference_paths(source_dir)?;

    match std_fs::symlink_metadata(destination) {
        Ok(_) => {
            validate_owned_skill_source(destination, install_id, SKILL_OWNERSHIP_SOURCE_CUSTOM)?;
            remove_owned_skill_directory(destination, install_id)?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Could not inspect custom skill destination: {error}"
            ))
        }
    }

    std_fs::create_dir_all(destination)
        .map_err(|error| format!("Could not create custom skill directory: {error}"))?;
    let mut files = vec![vec!["SKILL.md".to_string()]];
    files.extend(references.iter().map(|(reference, _)| {
        vec![
            CUSTOM_SKILL_REFERENCES_DIR_NAME.to_string(),
            reference.name.clone(),
        ]
    }));
    let install_result = (|| -> Result<(), String> {
        let markdown_path = destination.join("SKILL.md");
        let mut file = std_fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&markdown_path)
            .map_err(|error| format!("Could not create custom SKILL.md: {error}"))?;
        file.write_all(markdown.as_bytes())
            .map_err(|error| format!("Could not write custom SKILL.md: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("Could not finalize custom SKILL.md: {error}"))?;
        if !references.is_empty() {
            let references_destination = destination.join(CUSTOM_SKILL_REFERENCES_DIR_NAME);
            std_fs::create_dir(&references_destination).map_err(|error| {
                format!("Could not create installed references directory: {error}")
            })?;
            for (reference, source_path) in &references {
                let destination_path = safe_child_path(
                    &references_destination,
                    std::slice::from_ref(&reference.name),
                )?;
                copy_custom_skill_reference(source_path, &destination_path)?;
            }
        }
        write_skill_ownership_marker_with_source(
            destination,
            install_id,
            SKILL_OWNERSHIP_SOURCE_CUSTOM,
        )?;
        write_skill_install_manifest(destination, install_id, &files)?;
        Ok(())
    })();
    if install_result.is_err() {
        remove_partial_skill_install(destination, &files);
    }
    install_result
}

fn is_reserved_skill_install_path(components: &[String]) -> bool {
    components.len() == 1
        && (components[0].eq_ignore_ascii_case(SKILL_OWNERSHIP_MARKER_FILE_NAME)
            || components[0].eq_ignore_ascii_case(SKILL_INSTALL_MANIFEST_FILE_NAME))
}

fn skill_install_directory(skills_dir: &Path, skill_id: &str) -> Result<PathBuf, String> {
    let safe_id = sanitize_file_segment(skill_id);
    if safe_id.is_empty() {
        return Err("Skill identifier is invalid.".to_string());
    }

    safe_child_path(skills_dir, &[safe_id])
}

fn ownership_marker_path(destination: &Path) -> PathBuf {
    destination.join(SKILL_OWNERSHIP_MARKER_FILE_NAME)
}

fn install_manifest_path(destination: &Path) -> PathBuf {
    destination.join(SKILL_INSTALL_MANIFEST_FILE_NAME)
}

fn expected_skill_ownership_id(skill_id: &str) -> String {
    sanitize_file_segment(skill_id)
}

fn ownership_error(destination: &Path) -> String {
    format!(
        "Refusing to modify {} because it is not a Skillz Vault-owned skill installation.",
        destination.to_string_lossy()
    )
}

fn read_skill_ownership_marker(
    destination: &Path,
    skill_id: &str,
) -> Result<SkillOwnershipMarker, String> {
    let marker_path = ownership_marker_path(destination);
    let marker_metadata =
        std_fs::symlink_metadata(&marker_path).map_err(|_| ownership_error(destination))?;
    if marker_metadata.file_type().is_symlink()
        || !marker_metadata.is_file()
        || marker_metadata.len() > MAX_SKILL_OWNERSHIP_MARKER_BYTES
    {
        return Err(ownership_error(destination));
    }
    let marker_bytes = std_fs::read(&marker_path).map_err(|_| ownership_error(destination))?;
    let marker: SkillOwnershipMarker =
        serde_json::from_slice(&marker_bytes).map_err(|_| ownership_error(destination))?;
    if marker.format_version != SKILL_OWNERSHIP_MARKER_VERSION
        || marker.skill_id != expected_skill_ownership_id(skill_id)
    {
        return Err(ownership_error(destination));
    }
    Ok(marker)
}

fn validate_owned_skill_directory(destination: &Path, skill_id: &str) -> Result<(), String> {
    let destination_metadata = std_fs::symlink_metadata(destination)
        .map_err(|error| format!("Could not inspect skill directory: {error}"))?;
    if destination_metadata.file_type().is_symlink() || !destination_metadata.is_dir() {
        return Err(ownership_error(destination));
    }

    read_skill_ownership_marker(destination, skill_id)?;
    Ok(())
}

fn validate_owned_skill_source(
    destination: &Path,
    skill_id: &str,
    expected_source: &str,
) -> Result<(), String> {
    validate_owned_skill_directory(destination, skill_id)?;
    let marker = read_skill_ownership_marker(destination, skill_id)?;
    if marker.source != expected_source {
        return Err(ownership_error(destination));
    }
    Ok(())
}

#[cfg(test)]
fn write_skill_ownership_marker(destination: &Path, skill_id: &str) -> Result<(), String> {
    write_skill_ownership_marker_with_source(destination, skill_id, SKILL_OWNERSHIP_SOURCE_CATALOG)
}

fn write_skill_ownership_marker_with_source(
    destination: &Path,
    skill_id: &str,
    source: &str,
) -> Result<(), String> {
    let marker = SkillOwnershipMarker {
        format_version: SKILL_OWNERSHIP_MARKER_VERSION,
        skill_id: expected_skill_ownership_id(skill_id),
        source: source.to_string(),
    };
    let bytes = serde_json::to_vec(&marker)
        .map_err(|error| format!("Could not encode Skillz Vault ownership marker: {error}"))?;
    let marker_path = ownership_marker_path(destination);
    let temporary_path = destination.join(format!(".skillzvault-owned-{}.tmp", Uuid::new_v4()));

    let write_result = (|| -> Result<(), String> {
        let mut marker_file = std_fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|error| format!("Could not create Skillz Vault ownership marker: {error}"))?;
        marker_file
            .write_all(&bytes)
            .map_err(|error| format!("Could not write Skillz Vault ownership marker: {error}"))?;
        marker_file.sync_all().map_err(|error| {
            format!("Could not finalize Skillz Vault ownership marker: {error}")
        })?;
        atomic_replace_file_blocking(&temporary_path, &marker_path).map_err(|error| {
            format!("Could not activate Skillz Vault ownership marker: {error}")
        })?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = std_fs::remove_file(&temporary_path);
    }

    write_result
}

fn write_skill_install_manifest(
    destination: &Path,
    skill_id: &str,
    files: &[Vec<String>],
) -> Result<(), String> {
    let files = normalize_skill_manifest_paths(files.to_vec())?
        .into_iter()
        .map(|components| components.join("/"))
        .collect();
    let manifest = SkillInstallManifest {
        format_version: SKILL_INSTALL_MANIFEST_VERSION,
        skill_id: expected_skill_ownership_id(skill_id),
        files,
    };
    let bytes = serde_json::to_vec(&manifest)
        .map_err(|error| format!("Could not encode Skillz Vault install manifest: {error}"))?;
    let manifest_path = install_manifest_path(destination);
    let temporary_path = destination.join(format!(".skillzvault-manifest-{}.tmp", Uuid::new_v4()));

    let write_result = (|| -> Result<(), String> {
        let mut manifest_file = std_fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|error| format!("Could not create Skillz Vault install manifest: {error}"))?;
        manifest_file
            .write_all(&bytes)
            .map_err(|error| format!("Could not write Skillz Vault install manifest: {error}"))?;
        manifest_file.sync_all().map_err(|error| {
            format!("Could not finalize Skillz Vault install manifest: {error}")
        })?;
        atomic_replace_file_blocking(&temporary_path, &manifest_path).map_err(|error| {
            format!("Could not activate Skillz Vault install manifest: {error}")
        })?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = std_fs::remove_file(&temporary_path);
    }

    write_result
}

fn manifest_error(destination: &Path) -> String {
    format!(
        "Refusing to modify {} because its Skillz Vault install manifest is missing or invalid.",
        destination.to_string_lossy()
    )
}

fn read_skill_install_manifest(
    destination: &Path,
    skill_id: &str,
) -> Result<Vec<Vec<String>>, String> {
    let manifest_path = install_manifest_path(destination);
    let metadata =
        std_fs::symlink_metadata(&manifest_path).map_err(|_| manifest_error(destination))?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() > MAX_SKILL_INSTALL_MANIFEST_BYTES
    {
        return Err(manifest_error(destination));
    }

    let bytes = std_fs::read(&manifest_path).map_err(|_| manifest_error(destination))?;
    let manifest: SkillInstallManifest =
        serde_json::from_slice(&bytes).map_err(|_| manifest_error(destination))?;
    if manifest.format_version != SKILL_INSTALL_MANIFEST_VERSION
        || manifest.skill_id != expected_skill_ownership_id(skill_id)
    {
        return Err(manifest_error(destination));
    }

    normalize_skill_manifest_paths(
        manifest
            .files
            .into_iter()
            .map(|path| manifest_path_components(&path))
            .collect::<Result<Vec<_>, _>>()?,
    )
    .map_err(|_| manifest_error(destination))
}

fn manifest_path_components(path: &str) -> Result<Vec<String>, String> {
    let components = Path::new(path)
        .components()
        .map(|component| match component {
            Component::Normal(value) => value
                .to_str()
                .map(|value| value.to_string())
                .ok_or_else(|| "Manifest path is not valid UTF-8.".to_string()),
            _ => Err("Manifest path is not a safe relative path.".to_string()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    if components.is_empty() || is_reserved_skill_install_path(&components) {
        return Err("Manifest path is empty or reserved.".to_string());
    }
    Ok(components)
}

fn normalize_skill_manifest_paths(files: Vec<Vec<String>>) -> Result<Vec<Vec<String>>, String> {
    if files.is_empty() || files.len() > MAX_MANIFEST_ENTRIES {
        return Err("Skill install manifest has an invalid number of files.".to_string());
    }

    let mut normalized = Vec::new();
    let mut seen = HashSet::new();
    for components in files {
        if components.is_empty() || is_reserved_skill_install_path(&components) {
            return Err("Skill install manifest contains an invalid path.".to_string());
        }
        for component in &components {
            validate_windows_path_component(component)?;
        }
        let key = components
            .iter()
            .map(|component| component.to_lowercase())
            .collect::<Vec<_>>()
            .join("/");
        if !seen.insert(key) {
            return Err("Skill install manifest contains duplicate paths.".to_string());
        }
        normalized.push(components);
    }
    if !normalized
        .iter()
        .any(|components| components.len() == 1 && components[0].eq_ignore_ascii_case("SKILL.md"))
    {
        return Err("Skill install manifest does not include SKILL.md.".to_string());
    }
    normalized.sort();
    Ok(normalized)
}

fn remove_partial_skill_install(destination: &Path, files: &[Vec<String>]) {
    for components in files {
        if let Ok(path) = safe_child_path(destination, components) {
            if let Ok(metadata) = std_fs::symlink_metadata(&path) {
                if metadata.is_file() && !metadata.file_type().is_symlink() {
                    let _ = std_fs::remove_file(path);
                }
            }
        }
    }
    for metadata_path in [
        ownership_marker_path(destination),
        install_manifest_path(destination),
    ] {
        if let Ok(metadata) = std_fs::symlink_metadata(&metadata_path) {
            if metadata.is_file() && !metadata.file_type().is_symlink() {
                let _ = std_fs::remove_file(metadata_path);
            }
        }
    }
    prune_empty_owned_directories(destination, files);
}

fn remove_owned_skill_directory(destination: &Path, skill_id: &str) -> Result<bool, String> {
    match std_fs::symlink_metadata(destination) {
        Ok(_) => {
            validate_owned_skill_directory(destination, skill_id)?;
            let files = read_skill_install_manifest(destination, skill_id)?;
            let file_paths = files
                .iter()
                .map(|components| safe_child_path(destination, components))
                .collect::<Result<Vec<_>, _>>()?;
            for (components, path) in files.iter().zip(&file_paths) {
                ensure_skill_path_has_no_symlink(destination, components)?;
                match std_fs::symlink_metadata(path) {
                    Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {}
                    Ok(_) => return Err(ownership_error(destination)),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!("Could not inspect installed skill file: {error}"))
                    }
                }
            }
            for path in file_paths {
                match std_fs::symlink_metadata(&path) {
                    Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                        std_fs::remove_file(path).map_err(|error| {
                            format!("Could not remove Skillz Vault-installed file: {error}")
                        })?;
                    }
                    Ok(_) => return Err(ownership_error(destination)),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!("Could not inspect installed skill file: {error}"));
                    }
                }
            }
            std_fs::remove_file(ownership_marker_path(destination)).map_err(|error| {
                format!("Could not remove Skillz Vault ownership marker: {error}")
            })?;
            std_fs::remove_file(install_manifest_path(destination)).map_err(|error| {
                format!("Could not remove Skillz Vault install manifest: {error}")
            })?;
            prune_empty_owned_directories(destination, &files);
            Ok(true)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Could not inspect skill directory: {error}")),
    }
}

fn ensure_skill_path_has_no_symlink(
    destination: &Path,
    components: &[String],
) -> Result<(), String> {
    let mut current = destination.to_path_buf();
    for component in components {
        current.push(component);
        match std_fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(ownership_error(destination));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => {
                return Err(format!("Could not inspect installed skill path: {error}"));
            }
        }
    }
    Ok(())
}

fn prune_empty_owned_directories(destination: &Path, files: &[Vec<String>]) {
    let mut directories = HashSet::new();
    for components in files {
        for depth in 1..components.len() {
            if let Ok(path) = safe_child_path(destination, &components[..depth]) {
                directories.insert(path);
            }
        }
    }
    let mut directories: Vec<_> = directories.into_iter().collect();
    directories.sort_by_key(|path| std::cmp::Reverse(path.components().count()));
    for directory in directories {
        if let Ok(metadata) = std_fs::symlink_metadata(&directory) {
            if metadata.is_dir() && !metadata.file_type().is_symlink() {
                let _ = std_fs::remove_dir(&directory);
            }
        }
    }
    if let Ok(metadata) = std_fs::symlink_metadata(destination) {
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            let _ = std_fs::remove_dir(destination);
        }
    }
}

fn safe_child_path(base: &Path, components: &[String]) -> Result<PathBuf, String> {
    let mut output = base.to_path_buf();
    for component in components {
        validate_windows_path_component(component)?;
        let path = Path::new(component);
        if path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err("Archive entry contains an unsafe path.".to_string());
        }
        output.push(component);
    }
    Ok(output)
}

fn validate_windows_path_component(component: &str) -> Result<(), String> {
    const RESERVED_DEVICE_NAMES: [&str; 6] = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"];

    let has_forbidden_character = component.chars().any(|character| {
        character <= '\u{1f}'
            || matches!(
                character,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
            )
    });
    if component.is_empty()
        || component.encode_utf16().count() > 255
        || component.ends_with([' ', '.'])
        || has_forbidden_character
    {
        return Err("Archive entry contains a Windows-unsafe path component.".to_string());
    }

    let device_stem = component
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches([' ', '.'])
        .to_ascii_uppercase();
    let is_numbered_device = device_stem
        .strip_prefix("COM")
        .or_else(|| device_stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    if RESERVED_DEVICE_NAMES.contains(&device_stem.as_str()) || is_numbered_device {
        return Err("Archive entry uses a reserved Windows device name.".to_string());
    }

    Ok(())
}

fn sanitize_file_segment(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect()
}

#[tauri::command]
fn is_portable_edition() -> bool {
    true
}

#[tauri::command]
async fn get_third_party_notices() -> Result<ThirdPartyNotices, String> {
    let library = tokio::task::spawn_blocking(bundled_skills::license_notices)
        .await
        .map_err(|error| error.to_string())??;
    Ok(ThirdPartyNotices {
        summary: app_license_summary(),
        application: APPLICATION_LICENSES,
        library,
    })
}

#[derive(Serialize)]
struct ThirdPartyNotices {
    summary: &'static str,
    application: &'static str,
    library: Option<bundled_skills::LibraryNotices>,
}

const APPLICATION_LICENSES: &str = concat!(
    "Skillz Vault — GPL-3.0-only\n\n",
    include_str!("../../LICENSE"),
    "\n\n",
    include_str!("../../THIRD_PARTY_DEPENDENCIES.txt")
);

fn app_license_summary() -> &'static str {
    let notices = include_str!("../../THIRD_PARTY_LICENSES.md");
    notices
        .split_once("## Starter skill sources")
        .map_or(notices, |(components, _)| components)
        .trim_end()
}

pub fn run() {
    let context = tauri::generate_context!();
    let context = {
        let mut context = context;
        for window in &mut context.config_mut().app.windows {
            window.create = false;
        }
        context
    };
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));

    let builder = builder.setup(|app| {
        let window = app.config().app.windows.first().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "Portable window configuration is missing.",
            )
        })?;
        let data = app_data_path(app.handle()).map_err(io::Error::other)?;
        tauri::WebviewWindowBuilder::from_config(app, window)?
            .data_directory(data.join("WebView2"))
            .build()?;
        Ok(())
    });

    builder
        .invoke_handler(tauri::generate_handler![
            archive_user_installed_skill,
            agent_skill_roots::add_agent_skill_source,
            agent_skill_roots::remove_agent_skill_source,
            agent_skill_roots::reconnect_agent_skill_source,
            local_skill_edit::save_user_installed_skill_markdown,
            delete_custom_skill,
            get_agent_target_state,
            get_codex_skills_state,
            list_custom_skills,
            get_user_installed_skill_markdown,
            get_user_skill_state,
            is_portable_edition,
            agent_skill_roots::get_connected_skill_folders,
            agent_skill_roots::open_connected_skill_folder,
            get_third_party_notices,
            install_custom_skill_for_target,
            open_agent_target_dir,
            open_codex_skills_dir,
            open_markdown_external_link,
            open_custom_skill_dir,
            open_installed_skill_dir,
            open_user_installed_skill_dir,
            pick_custom_skill_markdown,
            pick_custom_skill_references,
            restore_user_installed_skill,
            save_custom_skill,
            save_skill_note,
            select_agent_target_dir,
            select_codex_skills_dir,
            set_skill_favorite,
            set_skill_classification,
            uninstall_custom_skill_for_target,
        ])
        .run(context)
        .expect("error while running Skillz Vault");
}

#[cfg(test)]
mod tests {
    #[test]
    fn shared_notices_include_full_texts_independent_of_the_library() {
        assert!(super::app_license_summary().contains("Onest"));
        assert!(!super::app_license_summary().contains("## Starter skill sources"));
        assert!(super::APPLICATION_LICENSES.contains("END OF TERMS AND CONDITIONS"));
        assert!(super::APPLICATION_LICENSES.contains("SIL OPEN FONT LICENSE"));
        assert!(super::APPLICATION_LICENSES.contains("Copyright (c) Microsoft Corporation"));
    }

    use super::*;

    fn path_ends_with_segments(path: &Path, segments: &[&str]) -> bool {
        let mut components = path
            .components()
            .rev()
            .filter_map(|component| match component {
                Component::Normal(value) => Some(value.to_string_lossy()),
                _ => None,
            });

        segments.iter().rev().all(|segment| {
            components
                .next()
                .is_some_and(|value| value.eq_ignore_ascii_case(segment))
        })
    }

    #[test]
    fn agent_target_ids_match_frontend_values() {
        assert_eq!(
            serde_json::to_string(&AgentTargetId::GitHubCopilot).expect("serialize target"),
            "\"github-copilot\""
        );
        assert_eq!(
            serde_json::to_string(&AgentTargetId::OpenCode).expect("serialize target"),
            "\"opencode\""
        );
        assert_eq!(
            serde_json::to_string(&AgentTargetId::Antigravity).expect("serialize target"),
            "\"antigravity\""
        );
    }

    #[test]
    fn agent_target_settings_load_legacy_json_without_new_targets() {
        let settings = serde_json::from_value::<AgentTargetsSettings>(serde_json::json!({
            "codex": { "skillsDir": "C:\\Users\\test\\.codex\\skills" },
            "claude": { "skillsDir": null },
            "cursor": { "skillsDir": null },
            "other": { "skillsDir": null }
        }))
        .expect("parse legacy settings");

        assert_eq!(
            settings.codex.skills_dir.as_deref(),
            Some("C:\\Users\\test\\.codex\\skills")
        );
        assert!(settings.github_copilot.skills_dir.is_none());
        assert!(settings.opencode.skills_dir.is_none());
        assert!(settings.antigravity.skills_dir.is_none());
        assert!(settings.codex.disconnected_skill_dirs.is_empty());
        assert!(settings.codex.disconnected_destination.is_none());
    }

    #[test]
    fn opencode_candidates_include_compatibility_roots() {
        let candidates = agent_skill_roots::global_roots(
            AgentTargetId::OpenCode,
            Some(Path::new("C:/qa")),
            &HashMap::new(),
        );
        assert!(candidates
            .iter()
            .any(|path| path_ends_with_segments(path, &[".claude", "skills"])));
        assert!(candidates
            .iter()
            .any(|path| path_ends_with_segments(path, &[".agents", "skills"])));
    }

    #[test]
    fn antigravity_candidates_include_shared_agent_dir() {
        let candidates = agent_skill_roots::global_roots(
            AgentTargetId::Antigravity,
            Some(Path::new("C:/qa")),
            &HashMap::new(),
        );
        assert!(candidates
            .iter()
            .any(|path| path_ends_with_segments(path, &[".agents", "skills"])));
    }

    #[test]
    fn markdown_external_url_policy_only_allows_credential_free_https_urls() {
        assert!(validate_markdown_external_url("https://example.com/docs?q=skill#usage").is_ok());
        assert!(validate_markdown_external_url("http://example.com/docs").is_err());
        assert!(validate_markdown_external_url("javascript:alert(1)").is_err());
        assert!(validate_markdown_external_url("https://user:pass@example.com/docs").is_err());
    }

    #[test]
    fn safe_child_path_rejects_absolute_and_parent_components() {
        let base = std::env::temp_dir().join(format!("skillz-vault-safe-path-{}", Uuid::new_v4()));

        assert!(safe_child_path(&base, &["nested".to_string(), "SKILL.md".to_string()]).is_ok());
        assert!(safe_child_path(&base, &["..".to_string(), "evil.txt".to_string()]).is_err());
        assert!(safe_child_path(
            &base,
            &[format!(
                "{}{}evil.txt",
                std::path::MAIN_SEPARATOR,
                std::path::MAIN_SEPARATOR
            )]
        )
        .is_err());
    }

    #[test]
    fn safe_child_path_rejects_windows_unsafe_components() {
        let base = std::env::temp_dir().join(format!("skillz-vault-safe-path-{}", Uuid::new_v4()));
        let unsafe_components = ["note.txt:secret", "CON.txt", "trailing.", "bad?.txt"];

        for component in unsafe_components {
            assert!(
                safe_child_path(&base, &[component.to_string()]).is_err(),
                "expected {component:?} to be rejected"
            );
        }
    }

    #[test]
    fn skill_manifest_rejects_case_insensitive_duplicate_paths() {
        let result = normalize_skill_manifest_paths(vec![
            vec!["SKILL.md".to_string()],
            vec!["docs".to_string(), "README.md".to_string()],
            vec!["DOCS".to_string(), "readme.MD".to_string()],
        ]);

        assert!(result.is_err());
    }

    #[test]
    fn skill_install_directory_stays_inside_skills_directory() {
        let skills_dir =
            std::env::temp_dir().join(format!("skillz-vault-skills-root-{}", Uuid::new_v4()));

        let traversal = skill_install_directory(&skills_dir, "../outside")
            .expect("sanitized skill id should remain inside skills root");

        assert_eq!(traversal, skills_dir.join("---outside"));
        assert!(skill_install_directory(&skills_dir, "").is_err());
    }

    #[test]
    fn managed_skill_directory_requires_catalog_ownership_and_manifest() {
        let skills_dir =
            std::env::temp_dir().join(format!("skillz-vault-open-skill-{}", Uuid::new_v4()));
        let skill_dir = skills_dir.join("alpha");
        std_fs::create_dir_all(&skill_dir).expect("create managed skill directory");
        std_fs::write(skill_dir.join("SKILL.md"), "# Alpha").expect("write skill markdown");
        write_skill_ownership_marker(&skill_dir, "alpha").expect("write ownership marker");
        write_skill_install_manifest(&skill_dir, "alpha", &[vec!["SKILL.md".to_string()]])
            .expect("write install manifest");

        assert_eq!(
            managed_skill_directory(&skills_dir, "alpha").expect("resolve managed skill"),
            skill_dir
        );

        write_skill_ownership_marker_with_source(
            &skill_dir,
            "alpha",
            SKILL_OWNERSHIP_SOURCE_CUSTOM,
        )
        .expect("replace ownership source");
        assert!(managed_skill_directory(&skills_dir, "alpha").is_err());

        std_fs::remove_dir_all(&skills_dir).expect("remove managed skill fixture");
    }

    #[test]
    fn user_skill_note_validation_rejects_over_limit_and_removes_blank_note() {
        let mut state = UserSkillState::default();
        update_user_skill_note(&mut state, "alpha", "personal note").expect("save note");
        assert_eq!(state.notes.get("alpha"), Some(&"personal note".to_string()));

        update_user_skill_note(&mut state, "alpha", "   ").expect("remove blank note");
        assert!(!state.notes.contains_key("alpha"));

        let long_note = "a".repeat(MAX_USER_SKILL_NOTE_CHARS + 1);
        let result = update_user_skill_note(&mut state, "alpha", &long_note);
        assert!(result.is_err());
    }

    #[test]
    fn classification_survives_notes_favorites_and_serialization() {
        let mut state = UserSkillState::default();
        let value = SkillClassification {
            tags: vec!["design".into()],
            apps: vec!["Figma".into()],
        };
        update_skill_classification(&mut state, "user-file:one", Some(value.clone()))
            .expect("save classification");
        update_user_skill_note(&mut state, "user-file:one", "keep").expect("save note");
        update_user_skill_favorite(&mut state, "user-file:one", true).expect("save favorite");
        let restored: UserSkillState =
            serde_json::from_slice(&serde_json::to_vec(&state).expect("serialize"))
                .expect("deserialize");
        assert_eq!(restored.classifications.get("user-file:one"), Some(&value));
    }

    #[test]
    fn classification_empty_override_and_reset_are_distinct() {
        let mut state = UserSkillState::default();
        update_skill_classification(
            &mut state,
            "custom:one",
            Some(SkillClassification::default()),
        )
        .expect("clear labels");
        assert!(state.classifications.contains_key("custom:one"));
        update_skill_classification(&mut state, "custom:one", None).expect("reset automatic");
        assert!(!state.classifications.contains_key("custom:one"));
    }

    #[test]
    fn classification_rejects_invalid_labels_without_changing_saved_value() {
        let mut state = UserSkillState::default();
        let invalid = SkillClassification {
            tags: vec!["x".repeat(65)],
            apps: vec![],
        };
        assert!(update_skill_classification(&mut state, "user-file:one", Some(invalid)).is_err());
        assert!(state.classifications.is_empty());
    }

    #[test]
    fn classification_persists_in_existing_user_state_file() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime");
        runtime.block_on(async {
            let path = std::env::temp_dir().join(format!(
                "skillzvault-classification-{}.json",
                Uuid::new_v4()
            ));
            fs::write(
                &path,
                br#"{"notes":{"alpha":"Keep"},"favoriteSkillIds":["alpha"]}"#,
            )
            .await
            .expect("legacy state");
            let mut state = read_user_skill_state_path(&path)
                .await
                .expect("read legacy state");
            let value = SkillClassification {
                tags: vec!["testing".into()],
                apps: vec!["Playwright".into()],
            };
            update_skill_classification(&mut state, "user-file:one", Some(value.clone()))
                .expect("classify");
            write_user_skill_state_path(&path, &state)
                .await
                .expect("persist");
            let restored = read_user_skill_state_path(&path)
                .await
                .expect("read persisted state");
            fs::remove_file(&path).await.expect("remove test fixture");
            assert_eq!(restored.classifications.get("user-file:one"), Some(&value));
            assert_eq!(
                restored.notes.get("alpha").map(String::as_str),
                Some("Keep")
            );
            assert_eq!(restored.favorite_skill_ids, vec!["alpha"]);
        });
    }

    #[test]
    fn favorite_updates_are_sorted_deduped_and_serializable() {
        let mut state = UserSkillState::default();
        update_user_skill_favorite(&mut state, "beta", true).expect("favorite beta");
        update_user_skill_favorite(&mut state, "alpha", true).expect("favorite alpha");
        update_user_skill_favorite(&mut state, "beta", true).expect("favorite beta again");
        assert_eq!(state.favorite_skill_ids, vec!["alpha", "beta"]);

        update_user_skill_favorite(&mut state, "alpha", false).expect("unfavorite alpha");
        assert_eq!(state.favorite_skill_ids, vec!["beta"]);

        let json = serde_json::to_string(&state).expect("serialize state");
        let restored: UserSkillState = serde_json::from_str(&json).expect("deserialize state");
        assert_eq!(restored.favorite_skill_ids, vec!["beta"]);
    }

    #[test]
    fn uninstall_removes_only_matching_owned_skill_directory() {
        let root =
            std::env::temp_dir().join(format!("skillz-vault-owned-uninstall-{}", Uuid::new_v4()));
        let destination = root.join("alpha");
        std_fs::create_dir_all(&destination).expect("create owned skill directory");
        std_fs::write(destination.join("SKILL.md"), "# Alpha").expect("write skill markdown");
        std_fs::write(root.join("keep.txt"), "sentinel").expect("write parent sentinel");
        write_skill_ownership_marker(&destination, "alpha").expect("mark owned skill");
        write_skill_install_manifest(&destination, "alpha", &[vec!["SKILL.md".to_string()]])
            .expect("write owned file manifest");

        let removed = remove_owned_skill_directory(&destination, "alpha")
            .expect("owned skill should be removable");

        assert!(removed);
        assert!(!destination.exists());
        assert_eq!(
            std_fs::read_to_string(root.join("keep.txt")).expect("read sentinel"),
            "sentinel"
        );
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_removes_only_manifest_files_and_preserves_user_added_files() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-manifest-uninstall-{}",
            Uuid::new_v4()
        ));
        let destination = root.join("alpha");
        std_fs::create_dir_all(destination.join("examples")).expect("create owned subdirectory");
        std_fs::create_dir_all(destination.join("notes")).expect("create user subdirectory");
        std_fs::write(destination.join("SKILL.md"), "# Alpha").expect("write skill markdown");
        std_fs::write(destination.join("examples").join("owned.txt"), "owned")
            .expect("write owned example");
        std_fs::write(
            destination.join("notes").join("personal.md"),
            "user content",
        )
        .expect("write user content");
        write_skill_ownership_marker(&destination, "alpha").expect("mark owned skill");
        write_skill_install_manifest(
            &destination,
            "alpha",
            &[
                vec!["SKILL.md".to_string()],
                vec!["examples".to_string(), "owned.txt".to_string()],
            ],
        )
        .expect("write owned file manifest");

        let removed = remove_owned_skill_directory(&destination, "alpha")
            .expect("owned files should be removable");

        assert!(removed);
        assert!(!destination.join("SKILL.md").exists());
        assert!(!destination.join("examples").exists());
        assert!(!destination.join(SKILL_OWNERSHIP_MARKER_FILE_NAME).exists());
        assert!(!destination.join(SKILL_INSTALL_MANIFEST_FILE_NAME).exists());
        assert_eq!(
            std_fs::read_to_string(destination.join("notes").join("personal.md"))
                .expect("read user content"),
            "user content"
        );
        assert!(destination.exists());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_tolerates_already_removed_manifest_file() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-missing-owned-file-{}",
            Uuid::new_v4()
        ));
        let destination = root.join("alpha");
        std_fs::create_dir_all(&destination).expect("create owned skill directory");
        std_fs::write(destination.join("SKILL.md"), "# Alpha").expect("write skill markdown");
        write_skill_ownership_marker(&destination, "alpha").expect("mark owned skill");
        write_skill_install_manifest(
            &destination,
            "alpha",
            &[
                vec!["SKILL.md".to_string()],
                vec!["examples".to_string(), "already-removed.txt".to_string()],
            ],
        )
        .expect("write owned file manifest");

        let removed = remove_owned_skill_directory(&destination, "alpha")
            .expect("missing owned file should not block uninstall");

        assert!(removed);
        assert!(!destination.exists());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_preserves_legacy_owned_directory_without_file_manifest() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-legacy-owned-uninstall-{}",
            Uuid::new_v4()
        ));
        let destination = root.join("alpha");
        std_fs::create_dir_all(&destination).expect("create legacy skill directory");
        std_fs::write(destination.join("SKILL.md"), "# Alpha").expect("write skill markdown");
        std_fs::write(destination.join("user-note.txt"), "do not remove")
            .expect("write user sentinel");
        write_skill_ownership_marker(&destination, "alpha").expect("mark legacy owned skill");

        let result = remove_owned_skill_directory(&destination, "alpha");

        assert!(result.is_err());
        assert!(destination.join("SKILL.md").is_file());
        assert!(destination.join("user-note.txt").is_file());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn installed_skills_inventory_separates_managed_and_user_skills() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-installed-skill-inventory-{}",
            Uuid::new_v4()
        ));
        let managed = root.join("managed-skill");
        let user = root.join("user-skill");
        std_fs::create_dir_all(&managed).expect("create managed skill directory");
        std_fs::create_dir_all(&user).expect("create user skill directory");
        std_fs::write(managed.join("SKILL.md"), "# Managed").expect("write managed markdown");
        write_skill_ownership_marker(&managed, "managed-skill").expect("mark managed skill");
        write_skill_install_manifest(&managed, "managed-skill", &[vec!["SKILL.md".to_string()]])
            .expect("write managed manifest");
        std_fs::write(
            user.join("SKILL.md"),
            "---\nname: User workflow\ndescription: A local workflow maintained outside the catalog.\nrepository: https://github.com/example/user-workflow\n---\n# User workflow\n\n## Usage\nRun it locally.",
        )
        .expect("write user markdown");

        let inventory = inspect_installed_skills(&root).expect("inspect installed skills");

        assert_eq!(inventory.managed_skill_ids, vec!["managed-skill"]);
        assert_eq!(inventory.user_installed_skills.len(), 1);
        let user_skill = &inventory.user_installed_skills[0];
        assert_eq!(user_skill.id, "user-skill");
        assert_eq!(user_skill.name, "User workflow");
        assert_eq!(
            user_skill.description.as_deref(),
            Some("A local workflow maintained outside the catalog.")
        );
        assert_eq!(
            user_skill.source_repo.as_deref(),
            Some("example/user-workflow")
        );
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_skill_archive_round_trip_preserves_the_complete_user_directory() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-archive-round-trip-{}",
            Uuid::new_v4()
        ));
        let skills_dir = root.join("skills");
        let skill_dir = skills_dir.join("private-workflow");
        std_fs::create_dir_all(skill_dir.join("assets")).expect("create user skill fixture");
        std_fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: Private workflow\n---\n# Private workflow",
        )
        .expect("write user skill markdown");
        std_fs::write(skill_dir.join("assets").join("notes.txt"), "keep me")
            .expect("write user-owned nested file");

        archive_user_skill(&skills_dir, "private-workflow").expect("archive user skill");

        assert!(!skill_dir.exists());
        let archived = inspect_archived_user_skills(&skills_dir).expect("inspect user archive");
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].id, "private-workflow");
        let archived_dir = archived_user_installed_skill_dir(&skills_dir, "private-workflow")
            .expect("resolve archived skill");
        assert_eq!(
            std_fs::read_to_string(archived_dir.join("assets").join("notes.txt"))
                .expect("read archived nested file"),
            "keep me"
        );

        restore_user_skill(&skills_dir, "private-workflow").expect("restore user skill");

        assert!(inspect_archived_user_skills(&skills_dir)
            .expect("inspect empty user archive")
            .is_empty());
        assert_eq!(
            std_fs::read_to_string(skill_dir.join("assets").join("notes.txt"))
                .expect("read restored nested file"),
            "keep me"
        );
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_skill_archive_refuses_unowned_archive_root_and_name_collisions() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-archive-collision-{}",
            Uuid::new_v4()
        ));
        let skills_dir = root.join("skills");
        let skill_dir = skills_dir.join("private-workflow");
        std_fs::create_dir_all(&skill_dir).expect("create user skill fixture");
        std_fs::write(skill_dir.join("SKILL.md"), "# Private workflow")
            .expect("write user skill markdown");
        let archive_dir = user_archived_skills_dir(&skills_dir).expect("resolve archive root");
        std_fs::create_dir_all(&archive_dir).expect("create unowned archive collision");

        let unowned_result = archive_user_skill(&skills_dir, "private-workflow");

        assert!(unowned_result.is_err());
        assert!(skill_dir.is_dir());
        std_fs::remove_dir(&archive_dir).expect("remove empty collision fixture");
        ensure_user_archive(&skills_dir).expect("create owned archive root");
        std_fs::create_dir_all(archive_dir.join("private-workflow"))
            .expect("create archived name collision");

        let collision_result = archive_user_skill(&skills_dir, "private-workflow");

        assert!(collision_result.is_err());
        assert!(skill_dir.is_dir());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_skill_archive_refuses_skillz_vault_owned_installations() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-archive-owned-{}",
            Uuid::new_v4()
        ));
        let skills_dir = root.join("skills");
        let skill_dir = skills_dir.join("managed-skill");
        std_fs::create_dir_all(&skill_dir).expect("create managed skill fixture");
        std_fs::write(skill_dir.join("SKILL.md"), "# Managed skill")
            .expect("write managed markdown");
        write_skill_ownership_marker(&skill_dir, "managed-skill").expect("mark managed skill");
        write_skill_install_manifest(&skill_dir, "managed-skill", &[vec!["SKILL.md".to_string()]])
            .expect("write managed manifest");

        let result = archive_user_skill(&skills_dir, "managed-skill");

        assert!(result.is_err());
        assert!(skill_dir.is_dir());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_installed_skill_uses_h1_as_description_fallback() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-skill-description-fallback-{}",
            Uuid::new_v4()
        ));
        let skill_dir = root.join("my-private-skill");
        std_fs::create_dir_all(&skill_dir).expect("create user skill directory");
        std_fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: Private workflow\n---\n# Fallback description\n\nInternal details.",
        )
        .expect("write user markdown");

        let skill = read_user_installed_skill(&skill_dir, "my-private-skill")
            .expect("read user-installed skill");

        assert_eq!(skill.name, "Private workflow");
        assert_eq!(skill.description.as_deref(), Some("Fallback description"));
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_installed_skill_reads_folded_frontmatter_description() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-skill-folded-description-{}",
            Uuid::new_v4()
        ));
        let skill_dir = root.join("looper");
        std_fs::create_dir_all(&skill_dir).expect("create user skill directory");
        std_fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: looper\ndescription: >\n  Scaffold a well-designed agent loop with\n  cross-model review.\ndisable-model-invocation: true\n---\n\n# Looper",
        )
        .expect("write user markdown");

        let skill =
            read_user_installed_skill(&skill_dir, "looper").expect("read user-installed skill");

        assert_eq!(
            skill.description.as_deref(),
            Some("Scaffold a well-designed agent loop with cross-model review.")
        );
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn user_installed_skill_reads_literal_frontmatter_description() {
        let frontmatter =
            "name: literal\ndescription: |\n  First line.\n  Second line.\nnext: value";

        assert_eq!(
            user_skill_frontmatter_value(frontmatter, &["description"]).as_deref(),
            Some("First line.\nSecond line.")
        );
    }

    #[test]
    fn user_installed_skill_uses_folder_name_without_markdown_metadata() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-user-skill-metadata-{}",
            Uuid::new_v4()
        ));
        let skill_dir = root.join("my-private-skill");
        std_fs::create_dir_all(&skill_dir).expect("create user skill directory");
        std_fs::write(skill_dir.join("SKILL.md"), "#\n\n").expect("write sparse markdown");

        let skill = read_user_installed_skill(&skill_dir, "my-private-skill")
            .expect("read user-installed skill");

        assert_eq!(skill.name, "my-private-skill");
        assert!(skill.description.is_none());
        assert!(skill.source_repo.is_none());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_preserves_unmarked_colliding_user_directory() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-unmarked-collision-{}",
            Uuid::new_v4()
        ));
        let destination = root.join("alpha");
        std_fs::create_dir_all(&destination).expect("create user directory");
        std_fs::write(destination.join("user-note.txt"), "do not remove")
            .expect("write user sentinel");

        let result = remove_owned_skill_directory(&destination, "alpha");

        assert!(result.is_err());
        assert!(destination.join("user-note.txt").is_file());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_preserves_marker_with_mismatched_skill_identity() {
        let root =
            std::env::temp_dir().join(format!("skillz-vault-marker-mismatch-{}", Uuid::new_v4()));
        let destination = root.join("alpha");
        std_fs::create_dir_all(&destination).expect("create skill directory");
        std_fs::write(destination.join("user-note.txt"), "do not remove")
            .expect("write user sentinel");
        write_skill_ownership_marker(&destination, "beta").expect("write mismatched marker");

        let result = remove_owned_skill_directory(&destination, "alpha");

        assert!(result.is_err());
        assert!(destination.join("user-note.txt").is_file());
        let _ = std_fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn uninstall_rejects_symlinked_skill_directory() {
        use std::os::unix::fs::symlink;

        let root =
            std::env::temp_dir().join(format!("skillz-vault-symlink-collision-{}", Uuid::new_v4()));
        let owned = root.join("owned");
        let destination = root.join("alpha");
        std_fs::create_dir_all(&owned).expect("create owned fixture");
        std_fs::write(owned.join("user-note.txt"), "do not remove").expect("write user sentinel");
        symlink(&owned, &destination).expect("create fixture symlink");

        let result = remove_owned_skill_directory(&destination, "alpha");

        assert!(result.is_err());
        assert!(owned.join("user-note.txt").is_file());
        let _ = std_fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn uninstall_rejects_symlinked_skill_directory_when_supported() {
        use std::os::windows::fs::symlink_dir;

        let root =
            std::env::temp_dir().join(format!("skillz-vault-symlink-collision-{}", Uuid::new_v4()));
        let owned = root.join("owned");
        let destination = root.join("alpha");
        std_fs::create_dir_all(&owned).expect("create owned fixture");
        std_fs::write(owned.join("user-note.txt"), "do not remove").expect("write user sentinel");

        match symlink_dir(&owned, &destination) {
            Ok(()) => {
                let result = remove_owned_skill_directory(&destination, "alpha");
                assert!(result.is_err());
                assert!(owned.join("user-note.txt").is_file());
            }
            Err(error)
                if error.kind() == io::ErrorKind::PermissionDenied
                    || error.raw_os_error() == Some(1314) =>
            {
                eprintln!("Windows symlink fixture skipped: {error}");
            }
            Err(error) => panic!("create fixture symlink: {error}"),
        }

        let _ = std_fs::remove_file(&destination);
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn custom_skill_markdown_is_canonical_and_preserves_body() {
        let markdown =
            "---\nname: Old name\ndescription: Old description\n---\n\n# Workflow\n\nDo the work.";
        let canonical =
            canonical_custom_skill_markdown("Release \"guardian\"", "Checks a release.", markdown)
                .expect("canonical custom skill");

        let (frontmatter, body) = split_user_skill_frontmatter(&canonical);
        assert_eq!(
            user_skill_frontmatter_value(frontmatter, &["name"]).as_deref(),
            Some("Release \"guardian\"")
        );
        assert_eq!(
            user_skill_frontmatter_value(frontmatter, &["description"]).as_deref(),
            Some("Checks a release.")
        );
        assert_eq!(body.trim(), "# Workflow\n\nDo the work.");
        assert!(!canonical.contains("Old description"));
    }

    #[test]
    fn custom_skill_long_unicode_description_survives_save_read_and_import() {
        let root = std::env::temp_dir().join(format!("skillzvault-fields-{}", Uuid::new_v4()));
        std_fs::create_dir(&root).unwrap();
        let description = "😀".repeat(MAX_CUSTOM_SKILL_DESCRIPTION_CHARS);
        let name = "Я".repeat(MAX_CUSTOM_SKILL_NAME_CHARS);
        let markdown =
            canonical_custom_skill_markdown(&name, &description, "# Instructions").unwrap();
        let file = root.join("SKILL.md");
        std_fs::write(&file, &markdown).unwrap();
        let saved = read_custom_skill(&root, "unicode-skill").unwrap();
        let imported = read_custom_skill_import(&file).unwrap();
        assert_eq!(saved.description.as_deref(), Some(description.as_str()));
        assert_eq!(imported.description.as_deref(), Some(description.as_str()));
        assert!(validate_custom_skill_fields(&name, &format!("{description}x"), "# Body").is_err());
        assert!(validate_custom_skill_fields(&format!("{name}x"), "", "# Body").is_err());
        assert!(validate_custom_skill_fields(
            "Name",
            "",
            "\u{feff}---\r\nname: Only header\r\n---\r\n"
        )
        .is_err());
        std_fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn custom_skill_validation_rejects_empty_markdown_and_unsafe_ids() {
        assert!(canonical_custom_skill_markdown("Valid", "", "   ").is_err());
        assert!(validate_custom_skill_id("../outside").is_err());
        assert!(validate_custom_skill_id("UPPERCASE").is_err());
        assert_eq!(
            validate_custom_skill_id("release-check").as_deref(),
            Ok("release-check")
        );
    }

    #[test]
    fn custom_skill_delete_removes_storage_and_owned_installation() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-custom-delete-{}",
            Uuid::new_v4().simple()
        ));
        let custom_root = root.join("custom-skills");
        let skill_dir = custom_root.join("release-check");
        let install_id = custom_skill_install_id("release-check");
        let destination = root.join("agent-skills").join(&install_id);
        std_fs::create_dir_all(&skill_dir).expect("create custom skill fixture");
        let markdown = canonical_custom_skill_markdown(
            "Release check",
            "Checks a release.",
            "# Release check\n\nVerify the installer.",
        )
        .expect("build custom skill markdown");
        std_fs::write(skill_dir.join("SKILL.md"), markdown).expect("write custom skill fixture");
        install_custom_skill_directory(&skill_dir, &destination, &install_id)
            .expect("install custom skill fixture");

        delete_custom_skill_storage(
            &custom_root,
            &skill_dir,
            "release-check",
            &install_id,
            std::slice::from_ref(&destination),
        )
        .expect("delete custom skill");

        assert!(!skill_dir.exists());
        assert!(!destination.exists());
        assert!(custom_root.exists());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn custom_skill_delete_refuses_unowned_installation_and_keeps_storage() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-custom-delete-unowned-{}",
            Uuid::new_v4().simple()
        ));
        let custom_root = root.join("custom-skills");
        let skill_dir = custom_root.join("release-check");
        let destination = root.join("agent-skills/local-release-check");
        std_fs::create_dir_all(&skill_dir).expect("create custom skill fixture");
        std_fs::create_dir_all(&destination).expect("create unowned installation fixture");
        let markdown = canonical_custom_skill_markdown(
            "Release check",
            "Checks a release.",
            "# Release check\n\nVerify the installer.",
        )
        .expect("build custom skill markdown");
        std_fs::write(skill_dir.join("SKILL.md"), markdown).expect("write custom skill fixture");
        std_fs::write(destination.join("user-file.txt"), "keep me")
            .expect("write user-owned sentinel");

        let result = delete_custom_skill_storage(
            &custom_root,
            &skill_dir,
            "release-check",
            "local-release-check",
            std::slice::from_ref(&destination),
        );

        assert!(result.is_err());
        assert!(skill_dir.exists());
        assert!(destination.join("user-file.txt").exists());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn custom_skill_install_is_inventoried_separately_and_removable() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-custom-install-{}",
            Uuid::new_v4().simple()
        ));
        let source_dir = root.join("source");
        let skills_dir = root.join("skills");
        let destination = skills_dir.join("local-release-check");
        std_fs::create_dir_all(&source_dir).expect("create custom source");
        std_fs::create_dir_all(&skills_dir).expect("create skills directory");
        let source = source_dir.join("SKILL.md");
        std_fs::write(
            &source,
            "---\nname: \"Release check\"\ndescription: \"Checks releases.\"\n---\n\n# Release check\n\nInspect the build.\n",
        )
        .expect("write custom source");
        let references_dir = source_dir.join(CUSTOM_SKILL_REFERENCES_DIR_NAME);
        std_fs::create_dir(&references_dir).expect("create references directory");
        std_fs::write(references_dir.join("checklist.txt"), "verify installer")
            .expect("write reference");

        install_custom_skill_directory(&source_dir, &destination, "local-release-check")
            .expect("install custom skill");
        let inventory = inspect_installed_skills(&skills_dir).expect("inspect installed skills");
        assert_eq!(inventory.custom_skill_ids, vec!["release-check"]);
        assert!(inventory.managed_skill_ids.is_empty());
        validate_owned_skill_source(
            &destination,
            "local-release-check",
            SKILL_OWNERSHIP_SOURCE_CUSTOM,
        )
        .expect("custom ownership source");
        assert_eq!(
            std_fs::read_to_string(destination.join("references/checklist.txt"))
                .expect("read installed reference"),
            "verify installer"
        );
        let manifest = read_skill_install_manifest(&destination, "local-release-check")
            .expect("read custom manifest");
        assert!(manifest.contains(&vec!["references".to_string(), "checklist.txt".to_string()]));

        remove_owned_skill_directory(&destination, "local-release-check")
            .expect("remove custom skill");
        assert!(!destination.exists());
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn custom_skill_references_accept_files_above_previous_count_and_size_limits() {
        let root =
            std::env::temp_dir().join(format!("skillz-vault-large-references-{}", Uuid::new_v4()));
        let source_dir = root.join("sources");
        let skill_dir = root.join("custom-skill");
        let installed = root.join("installed-skill");
        std_fs::create_dir_all(&source_dir).unwrap();
        std_fs::create_dir(&skill_dir).unwrap();
        let paths = (0..55)
            .map(|index| {
                let path = source_dir.join(format!("reference-{index:02}.bin"));
                let file = std_fs::File::create(&path).unwrap();
                file.set_len(if index < 4 { 26 * 1024 * 1024 } else { 1 })
                    .unwrap();
                path
            })
            .collect::<Vec<_>>();
        let picked = inspect_picked_custom_skill_references(&paths).unwrap();
        assert_eq!(picked.len(), 55);
        store_custom_skill_references(&skill_dir, &paths).unwrap();
        assert_eq!(
            read_custom_skill_reference_paths(&skill_dir).unwrap().len(),
            55
        );
        std_fs::write(
            skill_dir.join("SKILL.md"),
            canonical_custom_skill_markdown("large-references", "Test", "# Instructions").unwrap(),
        )
        .unwrap();
        install_custom_skill_directory(&skill_dir, &installed, "local-large-references").unwrap();
        let installed_references = read_custom_skill_reference_paths(&installed).unwrap();
        assert_eq!(installed_references.len(), 55);
        assert_eq!(
            installed_references
                .iter()
                .map(|(reference, _)| reference.size_bytes)
                .sum::<u64>(),
            104 * 1024 * 1024 + 51
        );
        assert_eq!(
            std_fs::metadata(installed.join("references/reference-00.bin"))
                .unwrap()
                .len(),
            26 * 1024 * 1024
        );
        std_fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn custom_skill_references_are_copied_without_overwriting_existing_files() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-custom-references-{}",
            Uuid::new_v4().simple()
        ));
        let skill_dir = root.join("custom-skill");
        let source = root.join("guide.txt");
        std_fs::create_dir_all(&skill_dir).expect("create custom skill directory");
        std_fs::write(&source, "reference body").expect("write source reference");

        store_custom_skill_references(&skill_dir, std::slice::from_ref(&source))
            .expect("store reference");
        assert_eq!(
            std_fs::read_to_string(skill_dir.join("references/guide.txt"))
                .expect("read stored reference"),
            "reference body"
        );

        let duplicate = store_custom_skill_references(&skill_dir, std::slice::from_ref(&source));
        assert!(duplicate.is_err());
        assert_eq!(
            std_fs::read_to_string(skill_dir.join("references/guide.txt"))
                .expect("read preserved reference"),
            "reference body"
        );
        let _ = std_fs::remove_dir_all(root);
    }

    #[test]
    fn custom_skill_install_refuses_user_owned_collision() {
        let root = std::env::temp_dir().join(format!(
            "skillz-vault-custom-collision-{}",
            Uuid::new_v4().simple()
        ));
        let source_dir = root.join("source");
        let source = source_dir.join("SKILL.md");
        let destination = root.join("local-release-check");
        std_fs::create_dir_all(&source_dir).expect("create source directory");
        std_fs::create_dir_all(&destination).expect("create user-owned destination");
        std_fs::write(
            &source,
            "---\nname: \"Release check\"\n---\n\n# Release check\n\nInspect the build.\n",
        )
        .expect("write source");
        std_fs::write(destination.join("keep.txt"), "user owned").expect("write user file");

        let result =
            install_custom_skill_directory(&source_dir, &destination, "local-release-check");

        assert!(result.is_err());
        assert_eq!(
            std_fs::read_to_string(destination.join("keep.txt")).expect("read user file"),
            "user owned"
        );
        let _ = std_fs::remove_dir_all(root);
    }
}
