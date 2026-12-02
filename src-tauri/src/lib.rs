use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn maps_root_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("app_data_dir failed: {e}"))?;
  let root = base.join("maps");
  fs::create_dir_all(&root).map_err(|e| format!("create_dir_all failed: {e}"))?;
  Ok(root)
}

fn sanitize_folder_name(name: &str) -> String {
  let trimmed = name.trim();
  if trimmed.is_empty() {
    return "Neuer Ordner".to_string();
  }
  let mut out = String::with_capacity(trimmed.len());
  for ch in trimmed.chars() {
    let invalid = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control();
    if invalid {
      out.push('_');
    } else {
      out.push(ch);
    }
  }
  out.trim().to_string()
}

fn unique_dir_path(base: &Path, folder_name: &str) -> PathBuf {
  let mut candidate = base.join(folder_name);
  if !candidate.exists() {
    return candidate;
  }
  let mut i = 2;
  loop {
    candidate = base.join(format!("{folder_name} ({i})"));
    if !candidate.exists() {
      return candidate;
    }
    i += 1;
  }
}

#[tauri::command]
fn get_maps_root_dir(app: AppHandle) -> Result<String, String> {
  let root = maps_root_dir(&app)?;
  Ok(root.to_string_lossy().to_string())
}

#[tauri::command]
fn create_folder_on_disk(app: AppHandle, name: String, parent_path: Option<String>) -> Result<String, String> {
  let root = maps_root_dir(&app)?;
  let parent = if let Some(p) = parent_path {
    PathBuf::from(p)
  } else {
    root.clone()
  };
  fs::create_dir_all(&parent).map_err(|e| format!("ensure parent failed: {e}"))?;

  let safe_name = sanitize_folder_name(&name);
  let target = unique_dir_path(&parent, &safe_name);
  fs::create_dir_all(&target).map_err(|e| format!("create folder failed: {e}"))?;
  Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn rename_folder_on_disk(path: String, new_name: String) -> Result<String, String> {
  let old = PathBuf::from(path);
  let parent = old
    .parent()
    .ok_or_else(|| "Invalid folder path".to_string())?
    .to_path_buf();
  let safe_name = sanitize_folder_name(&new_name);
  let new_path = unique_dir_path(&parent, &safe_name);
  fs::rename(&old, &new_path).map_err(|e| format!("rename folder failed: {e}"))?;
  Ok(new_path.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_folder_on_disk(path: String) -> Result<(), String> {
  let p = PathBuf::from(path);
  if p.exists() {
    fs::remove_dir_all(&p).map_err(|e| format!("delete folder failed: {e}"))?;
  }
  Ok(())
}

// ─── planner sync (see ui/planner/planner-sync.js) ───
// The sync folder is shared by Syncthing. Only the planner's own file names may be touched in it.

fn sync_name_ok(name: &str) -> bool {
  (name.starts_with("planner-") || name.starts_with("secondmap-test-"))
    && name.ends_with(".json")
    && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    && !name.contains("..")
}

fn sync_dir(folder: &str) -> Result<PathBuf, String> {
  let trimmed = folder.trim();
  if trimmed.is_empty() {
    return Err("No sync folder set".to_string());
  }
  let dir = PathBuf::from(trimmed);
  fs::create_dir_all(&dir).map_err(|e| format!("Cannot use sync folder {}: {e}", dir.display()))?;
  Ok(dir)
}

#[tauri::command]
fn sync_list(folder: String) -> Result<Vec<String>, String> {
  let dir = sync_dir(&folder)?;
  let mut names = Vec::new();
  for entry in fs::read_dir(&dir).map_err(|e| format!("Cannot read sync folder: {e}"))? {
    let entry = entry.map_err(|e| format!("Cannot read sync folder: {e}"))?;
    if let Some(name) = entry.file_name().to_str() {
      if sync_name_ok(name) {
        names.push(name.to_string());
      }
    }
  }
  names.sort();
  Ok(names)
}

#[tauri::command]
fn sync_read(folder: String, name: String) -> Result<String, String> {
  if !sync_name_ok(&name) {
    return Err(format!("Invalid file name: {name}"));
  }
  fs::read_to_string(sync_dir(&folder)?.join(&name)).map_err(|e| format!("Cannot read {name}: {e}"))
}

// Written to a temporary file first and renamed, so Syncthing never picks up a half-written file.
#[tauri::command]
fn sync_write(folder: String, name: String, text: String) -> Result<(), String> {
  if !sync_name_ok(&name) {
    return Err(format!("Invalid file name: {name}"));
  }
  let dir = sync_dir(&folder)?;
  let ignore = dir.join(".stignore");
  if !ignore.exists() {
    let _ = fs::write(&ignore, "// SecondMap: never sync temporary files\n*.tmp\n");
  }
  let tmp = dir.join(format!("{name}.tmp"));
  fs::write(&tmp, text).map_err(|e| format!("Cannot write {name}: {e}"))?;
  fs::rename(&tmp, dir.join(&name)).map_err(|e| format!("Cannot write {name}: {e}"))?;
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init());
  // Reminders: scheduled local notifications on the phone.
  #[cfg(mobile)]
  let builder = builder.plugin(tauri_plugin_notification::init());
  builder
    .invoke_handler(tauri::generate_handler![
      get_maps_root_dir,
      create_folder_on_disk,
      rename_folder_on_disk,
      delete_folder_on_disk,
      sync_list,
      sync_read,
      sync_write
    ])
    .setup(|app| {
      // The phone app is the planner only (mobile lite mode, see ui/planner/planner-mobile.js).
      #[cfg(mobile)]
      {
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("planner.html".into())).build()?;
      }
      // Create the main window programmatically so we can disable Tauri's
      // built-in file-drop handler. Without this, WebView2 on Windows intercepts
      // ALL dragover events and shows a prohibition cursor, breaking HTML5
      // drag-and-drop between sidebar elements.
      #[cfg(not(mobile))]
      {
        tauri::WebviewWindowBuilder::new(
          app,
          "main",
          tauri::WebviewUrl::App("index.html".into()),
        )
        .title("SecondMap")
        .inner_size(1280.0, 800.0)
        .resizable(true)
        .disable_drag_drop_handler()
        .build()?;
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
