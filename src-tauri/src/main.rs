use serde::Serialize;
use serde_json::json;
use std::{
  fs,
  io::{Read, Write},
  net::{TcpListener, TcpStream},
  path::{Path, PathBuf},
  process::{Child, Command, Stdio},
  sync::{Arc, Mutex},
  thread,
  time::{Duration, Instant},
};
#[cfg(unix)]
use std::os::unix::fs as unix_fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, HELP_SUBMENU_ID};
use tauri::{Manager, RunEvent, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_updater::UpdaterExt;
use uuid::Uuid;

const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(unix)]
const POSTGRES_FIXED_LIB_DIR: &str = "/tmp/metacells-pg-lib-000000000";
#[cfg(unix)]
const POSTGRES_FIXED_SHARE_DIR: &str = "/tmp/metacells-pg-share-000000000";

#[derive(Default)]
struct RuntimeState {
  children: Mutex<Vec<Child>>,
}

#[derive(Debug)]
struct LaunchTarget {
  app_url: String,
  children: Vec<Child>,
}

#[derive(Clone, Debug)]
struct RuntimeManifest {
  backend_main: String,
  node_binary: String,
  worker_main: String,
  nats_server: String,
  database_backend: String,
  postgres_binary: String,
  postgres_initdb: String,
  postgres_lib_dir: String,
  postgres_pkglib_dir: String,
}

#[derive(Debug)]
struct SqlitePaths {
  state_path: PathBuf,
  runtime_path: PathBuf,
  legacy_path: PathBuf,
}

#[derive(Serialize)]
struct DesktopUpdateStatus {
  available: bool,
  current_version: String,
  version: String,
  date: String,
  body: String,
  download_url: String,
  rollout_id: String,
}

#[tauri::command]
async fn desktop_check_for_update(app: tauri::AppHandle) -> Result<DesktopUpdateStatus, String> {
  let rollout_id = desktop_install_id(&app)?;
  let updater = desktop_updater(&app, &rollout_id)?;
  let current_version = app.package_info().version.to_string();
  match updater
    .check()
    .await
    .map_err(|error| format!("Failed to check for desktop update: {error}"))?
  {
    Some(update) => Ok(DesktopUpdateStatus {
      available: true,
      current_version: update.current_version,
      version: update.version,
      date: update
        .date
        .map(|value| value.to_string())
        .unwrap_or_default(),
      body: update.body.unwrap_or_default(),
      download_url: update.download_url.to_string(),
      rollout_id,
    }),
    None => Ok(DesktopUpdateStatus {
      available: false,
      current_version,
      version: String::new(),
      date: String::new(),
      body: String::new(),
      download_url: String::new(),
      rollout_id,
    }),
  }
}

#[tauri::command]
async fn desktop_install_update(app: tauri::AppHandle) -> Result<(), String> {
  let rollout_id = desktop_install_id(&app)?;
  let updater = desktop_updater(&app, &rollout_id)?;
  let update = updater
    .check()
    .await
    .map_err(|error| format!("Failed to check for desktop update: {error}"))?
    .ok_or_else(|| String::from("No desktop update is available"))?;

  update
    .download_and_install(|_chunk_length, _content_length| {}, || {})
    .await
    .map_err(|error| format!("Failed to download and install desktop update: {error}"))?;
  app.request_restart();
  Ok(())
}

fn desktop_install_id(app: &tauri::AppHandle) -> Result<String, String> {
  let path = app_data_root(app)?.join("desktop-install-id");
  if let Ok(value) = fs::read_to_string(&path) {
    let normalized = value.trim();
    if !normalized.is_empty() {
      return Ok(normalized.to_string());
    }
  }

  let value = Uuid::new_v4().to_string();
  fs::write(&path, format!("{value}\n")).map_err(|error| {
    format!(
      "Failed to write desktop updater install id {}: {error}",
      path.display()
    )
  })?;
  Ok(value)
}

fn desktop_updater(
  app: &tauri::AppHandle,
  rollout_id: &str,
) -> Result<tauri_plugin_updater::Updater, String> {
  let builder = app
    .updater_builder()
    .header("x-metacells-install-id", rollout_id)
    .map_err(|error| format!("Failed to configure desktop updater install id: {error}"))?
    .header("x-metacells-rollout-channel", "stable")
    .map_err(|error| format!("Failed to configure desktop updater channel: {error}"))?
    .header("x-metacells-updater-schema", "tauri-v2")
    .map_err(|error| format!("Failed to configure desktop updater schema: {error}"))?;

  builder
    .build()
    .map_err(|error| format!("Failed to initialize desktop updater: {error}"))
}

fn clipboard_command_error(program: &str, error: impl std::fmt::Display) -> String {
  format!("Clipboard command `{program}` failed: {error}")
}

fn clipboard_status_error(program: &str, stderr: &[u8]) -> String {
  let detail = String::from_utf8_lossy(stderr).trim().to_string();
  if detail.is_empty() {
    format!("Clipboard command `{program}` exited with an error")
  } else {
    format!("Clipboard command `{program}` exited with an error: {detail}")
  }
}

fn run_clipboard_write_command(program: &str, args: &[&str], text: &str) -> Result<(), String> {
  let mut child = Command::new(program)
    .args(args)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|error| clipboard_command_error(program, error))?;

  let mut stdin = child
    .stdin
    .take()
    .ok_or_else(|| format!("Clipboard command `{program}` did not expose stdin"))?;
  stdin
    .write_all(text.as_bytes())
    .map_err(|error| clipboard_command_error(program, error))?;
  drop(stdin);

  let output = child
    .wait_with_output()
    .map_err(|error| clipboard_command_error(program, error))?;
  if output.status.success() {
    Ok(())
  } else {
    Err(clipboard_status_error(program, &output.stderr))
  }
}

fn run_clipboard_read_command(program: &str, args: &[&str]) -> Result<String, String> {
  let output = Command::new(program)
    .args(args)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .output()
    .map_err(|error| clipboard_command_error(program, error))?;
  if !output.status.success() {
    return Err(clipboard_status_error(program, &output.stderr));
  }
  String::from_utf8(output.stdout)
    .map_err(|error| format!("Clipboard command `{program}` returned invalid UTF-8: {error}"))
}

#[cfg(target_os = "macos")]
fn write_system_clipboard_text(text: &str) -> Result<(), String> {
  run_clipboard_write_command("pbcopy", &[], text)
}

#[cfg(target_os = "macos")]
fn read_system_clipboard_text() -> Result<String, String> {
  run_clipboard_read_command("pbpaste", &[])
}

#[cfg(target_os = "windows")]
fn write_system_clipboard_text(text: &str) -> Result<(), String> {
  run_clipboard_write_command("cmd", &["/C", "clip"], text)
}

#[cfg(target_os = "windows")]
fn read_system_clipboard_text() -> Result<String, String> {
  run_clipboard_read_command("powershell", &["-NoProfile", "-Command", "Get-Clipboard -Raw"])
}

#[cfg(target_os = "linux")]
fn write_system_clipboard_text(text: &str) -> Result<(), String> {
  if std::env::var_os("WAYLAND_DISPLAY").is_some() {
    if run_clipboard_write_command("wl-copy", &[], text).is_ok() {
      return Ok(());
    }
  }
  if run_clipboard_write_command("xclip", &["-selection", "clipboard"], text).is_ok() {
    return Ok(());
  }
  if run_clipboard_write_command("xsel", &["--clipboard", "--input"], text).is_ok() {
    return Ok(());
  }
  Err(String::from(
    "Unable to write clipboard text: no supported clipboard tool was available",
  ))
}

#[cfg(target_os = "linux")]
fn read_system_clipboard_text() -> Result<String, String> {
  if std::env::var_os("WAYLAND_DISPLAY").is_some() {
    if let Ok(text) = run_clipboard_read_command("wl-paste", &["--no-newline"]) {
      return Ok(text);
    }
  }
  if let Ok(text) = run_clipboard_read_command("xclip", &["-o", "-selection", "clipboard"]) {
    return Ok(text);
  }
  if let Ok(text) = run_clipboard_read_command("xsel", &["--clipboard", "--output"]) {
    return Ok(text);
  }
  Err(String::from(
    "Unable to read clipboard text: no supported clipboard tool was available",
  ))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn write_system_clipboard_text(_text: &str) -> Result<(), String> {
  Err(String::from(
    "Clipboard write is not supported on this desktop platform",
  ))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn read_system_clipboard_text() -> Result<String, String> {
  Err(String::from(
    "Clipboard read is not supported on this desktop platform",
  ))
}

#[tauri::command]
fn clipboard_write_text(text: String) -> Result<(), String> {
  write_system_clipboard_text(&text)
}

#[tauri::command]
fn clipboard_read_text() -> Result<String, String> {
  read_system_clipboard_text()
}

fn ensure_external_url_allowed(url: &str) -> Result<(), String> {
  let parsed = tauri::Url::parse(url).map_err(|_| String::from("Invalid URL"))?;
  match parsed.scheme() {
    "https" | "http" => Ok(()),
    _ => Err(String::from("Only HTTP(S) URLs can be opened externally")),
  }
}

#[cfg(target_os = "macos")]
fn open_system_url(url: &str) -> Result<(), String> {
  Command::new("open")
    .arg(url)
    .status()
    .map_err(|error| format!("Failed to open browser: {error}"))
    .and_then(|status| {
      if status.success() {
        Ok(())
      } else {
        Err(String::from("Browser open command failed"))
      }
    })
}

#[cfg(target_os = "windows")]
fn open_system_url(url: &str) -> Result<(), String> {
  Command::new("rundll32")
    .args(["url.dll,FileProtocolHandler", url])
    .status()
    .map_err(|error| format!("Failed to open browser: {error}"))
    .and_then(|status| {
      if status.success() {
        Ok(())
      } else {
        Err(String::from("Browser open command failed"))
      }
    })
}

#[cfg(target_os = "linux")]
fn open_system_url(url: &str) -> Result<(), String> {
  Command::new("xdg-open")
    .arg(url)
    .status()
    .map_err(|error| format!("Failed to open browser: {error}"))
    .and_then(|status| {
      if status.success() {
        Ok(())
      } else {
        Err(String::from("Browser open command failed"))
      }
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn open_system_url(_url: &str) -> Result<(), String> {
  Err(String::from("Opening external URLs is not supported on this desktop platform"))
}

#[tauri::command]
fn desktop_open_url(url: String) -> Result<(), String> {
  ensure_external_url_allowed(&url)?;
  open_system_url(&url)
}

fn main() {
  let app = tauri::Builder::default()
    .menu(|app| {
      let menu = Menu::default(app)?;
      let about_metadata = AboutMetadata {
        name: Some(String::from("MetaCells")),
        version: Some(app.package_info().version.to_string()),
        copyright: Some(String::from(
          "Created by Yury Zubarovskiy 2026, all rights reserved",
        )),
        authors: Some(vec![String::from("Yury Zuabrovskiy")]),
        ..Default::default()
      };
      let about = PredefinedMenuItem::about(app, Some("About"), Some(about_metadata))?;
      for item in menu.items()? {
        if let Some(submenu) = item.as_submenu() {
          if submenu.id().as_ref() == HELP_SUBMENU_ID {
            submenu.append(&about)?;
          }
        }
      }
      Ok(menu)
    })
    .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
      }
    }))
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(tauri::generate_handler![
      clipboard_read_text,
      clipboard_write_text,
      desktop_check_for_update,
      desktop_install_update,
      desktop_open_url
    ])
    .manage(Arc::new(RuntimeState::default()))
    .setup(|app| {
      let window = app
        .get_webview_window("main")
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "main window missing"))?;
      let app_handle = app.handle().clone();
      let runtime_state = app.state::<Arc<RuntimeState>>().inner().clone();
      let _ = app.deep_link().register_all();

      thread::spawn(move || {
        if let Err(error) = bootstrap_window(&app_handle, &window, &runtime_state) {
          let message = format!("Desktop startup failed\n\n{}", error);
          show_error(&window, &message);
        }
      });

      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("failed to build MetaCells Tauri shell");

  app.run(run_cleanup);
}

fn run_cleanup(app: &tauri::AppHandle, event: RunEvent) {
  if let RunEvent::Exit = event {
    let state = app.state::<Arc<RuntimeState>>().inner().clone();
    let guard_result = state.children.lock();
    if let Ok(mut guard) = guard_result {
      for child in guard.iter_mut() {
        terminate_child(child);
      }
      guard.clear();
    }
  }
}

fn bootstrap_window(
  app: &tauri::AppHandle,
  window: &WebviewWindow,
  runtime_state: &Arc<RuntimeState>,
) -> Result<(), String> {
  write_bootstrap_log(app, "bootstrap_window.start");
  set_startup_detail(window, "Preparing desktop workspace...");

  let launch_target = resolve_launch_target(app, window)?;
  let LaunchTarget { app_url, children } = launch_target;

  if !children.is_empty() {
    let mut guard = runtime_state
      .children
      .lock()
      .map_err(|_| String::from("Failed to store backend process state"))?;
    guard.extend(children);
  }

  set_startup_detail(window, "Opening MetaCells...");
  write_bootstrap_log(
    app,
    &format!("bootstrap_window.navigate {}", app_url),
  );
  navigate_window(window, &app_url)
}

fn resolve_launch_target(
  app: &tauri::AppHandle,
  window: &WebviewWindow,
) -> Result<LaunchTarget, String> {
  if cfg!(debug_assertions) {
    let external_url = std::env::var("METACELLS_DESKTOP_URL")
      .ok()
      .map(|value| value.trim().to_string())
      .filter(|value| !value.is_empty());
    if let Some(url) = external_url {
      write_bootstrap_log(app, &format!("resolve_launch_target.external_url {}", url));
      set_startup_detail(window, "Using external development server...");
      set_startup_detail(window, "Waiting for external development server...");
      wait_for_http(&url, STARTUP_TIMEOUT)?;
      set_startup_detail(window, "External development server is ready.");
      return Ok(LaunchTarget {
        app_url: url,
        children: Vec::new(),
      });
    }
  }

  if cfg!(debug_assertions) {
    start_dev_backend(app, window)
  } else {
    start_bundled_backend(app, window)
  }
}

fn start_dev_backend(
  app: &tauri::AppHandle,
  window: &WebviewWindow,
) -> Result<LaunchTarget, String> {
  let project_root = current_project_root()?;
  set_startup_detail(window, "Resolved local project root.");
  let server_entry = project_root.join("server.js");
  if !server_entry.exists() {
    return Err(format!("Missing dev server entry: {}", server_entry.display()));
  }
  set_startup_detail(window, "Found local backend entry.");

  let app_port = get_free_port()?;
  let app_url = format!("http://127.0.0.1:{app_port}");
  set_startup_detail(window, &format!("Allocated local web port {app_port}."));
  let data_root = app_data_root(app)?;
  set_startup_detail(window, "Resolved desktop data directory.");
  let logs_dir = data_root.join("logs");
  fs::create_dir_all(&logs_dir)
    .map_err(|error| format!("Failed to create logs dir: {error}"))?;
  set_startup_detail(window, "Prepared desktop log directory.");
  let sqlite_legacy_path = data_root.join("metacells.db");
  let sqlite_state_path = data_root.join("metacells-state.db");
  let sqlite_runtime_path = data_root.join("metacells-runtime.db");
  let sqlite_paths = SqlitePaths {
    state_path: sqlite_state_path,
    runtime_path: sqlite_runtime_path,
    legacy_path: sqlite_legacy_path,
  };
  let log_path = logs_dir.join("tauri-backend-dev.log");
  let node_binary = resolve_dev_node_binary();
  set_startup_detail(window, "Resolved local Node runtime.");
  write_bootstrap_log(
    app,
    &format!(
      "start_dev_backend node={} server={} cwd={} url={} sqlite_state={} sqlite_runtime={} sqlite_legacy={} log={}",
      node_binary.display(),
      server_entry.display(),
      server_entry
        .parent()
        .map(|value| value.display().to_string())
        .unwrap_or_default(),
      app_url,
      sqlite_paths.state_path.display(),
      sqlite_paths.runtime_path.display(),
      sqlite_paths.legacy_path.display(),
      log_path.display()
    ),
  );

  set_startup_detail(window, "Launching local backend...");
  let child = spawn_backend_process(
    &node_binary,
    &server_entry,
    server_entry
      .parent()
      .ok_or_else(|| String::from("Failed to resolve dev server directory"))?,
    &app_url,
    Some(&sqlite_paths),
    &log_path,
    &[],
  )?;

  set_startup_detail(window, "Local backend process started.");
  set_startup_detail(window, "Waiting for local backend health check...");
  wait_for_http(&app_url, STARTUP_TIMEOUT)?;
  set_startup_detail(window, "Local backend health check passed.");
  write_bootstrap_log(app, &format!("start_dev_backend.ready {}", app_url));

  Ok(LaunchTarget {
    app_url,
    children: vec![child],
  })
}

fn start_bundled_backend(
  app: &tauri::AppHandle,
  window: &WebviewWindow,
) -> Result<LaunchTarget, String> {
  let source_runtime_root = resource_runtime_root(app)?;
  set_startup_detail(window, "Found bundled desktop runtime.");
  set_startup_detail(window, "Refreshing bundled runtime...");
  let runtime_root = stage_runtime_root(app, &source_runtime_root)?;
  set_startup_detail(window, "Bundled runtime is staged.");
  let manifest = read_runtime_manifest(&runtime_root)?;
  set_startup_detail(window, "Loaded desktop runtime manifest.");
  let server_entry = runtime_root.join(&manifest.backend_main);
  let node_binary = runtime_root.join(&manifest.node_binary);
  let worker_entry = if manifest.worker_main.is_empty() {
    PathBuf::new()
  } else {
    runtime_root.join(&manifest.worker_main)
  };
  let nats_binary = if manifest.nats_server.is_empty() {
    PathBuf::new()
  } else {
    runtime_root.join(&manifest.nats_server)
  };

  if !server_entry.exists() {
    return Err(format!(
      "Bundled backend entry is missing: {}",
      server_entry.display()
    ));
  }
  if !node_binary.exists() {
    return Err(format!(
      "Bundled Node binary is missing: {}",
      node_binary.display()
    ));
  }
  if !worker_entry.as_os_str().is_empty() && !worker_entry.exists() {
    return Err(format!(
      "Bundled worker entry is missing: {}",
      worker_entry.display()
    ));
  }
  if !nats_binary.as_os_str().is_empty() && !nats_binary.exists() {
    return Err(format!(
      "Bundled NATS server is missing: {}",
      nats_binary.display()
    ));
  }
  set_startup_detail(window, "Verified bundled runtime executables.");

  let app_port = get_free_port()?;
  let app_url = format!("http://127.0.0.1:{app_port}");
  let nats_port = get_free_port()?;
  let nats_http_port = get_free_port()?;
  let nats_url = format!("nats://127.0.0.1:{nats_port}");
  set_startup_detail(
    window,
    &format!("Allocated local ports: web {app_port}, broker {nats_port}."),
  );
  let data_root = app_data_root(app)?;
  set_startup_detail(window, "Resolved desktop data directory.");
  let logs_dir = data_root.join("logs");
  fs::create_dir_all(&logs_dir)
    .map_err(|error| format!("Failed to create logs dir: {error}"))?;
  set_startup_detail(window, "Prepared desktop log directory.");
  let sqlite_paths = if manifest.database_backend == "sqlite" {
    Some(SqlitePaths {
      state_path: data_root.join("metacells-state.db"),
      runtime_path: data_root.join("metacells-runtime.db"),
      legacy_path: data_root.join("metacells.db"),
    })
  } else {
    None
  };
  let nats_store_dir = data_root.join("nats").join("jetstream");
  fs::create_dir_all(&nats_store_dir)
    .map_err(|error| format!("Failed to create NATS store dir: {error}"))?;
  set_startup_detail(window, "Prepared broker persistence directory.");
  let log_path = logs_dir.join("tauri-backend.log");
  let worker_log_path = logs_dir.join("tauri-worker.log");
  let nats_log_path = logs_dir.join("tauri-nats.log");
  let postgres_log_path = logs_dir.join("tauri-postgres.log");
  write_bootstrap_log(
    app,
    &format!(
      "start_bundled_backend source_runtime={} staged_runtime={} node={} server={} worker={} nats={} cwd={} url={} sqlite_state={} sqlite_runtime={} sqlite_legacy={} nats_url={} nats_store={} db_backend={} log={} worker_log={} nats_log={} postgres_log={}",
      source_runtime_root.display(),
      runtime_root.display(),
      node_binary.display(),
      server_entry.display(),
      worker_entry.display(),
      nats_binary.display(),
      server_entry
        .parent()
        .map(|value| value.display().to_string())
        .unwrap_or_default(),
      app_url,
      sqlite_paths
        .as_ref()
        .map(|paths| paths.state_path.display().to_string())
        .unwrap_or_default(),
      sqlite_paths
        .as_ref()
        .map(|paths| paths.runtime_path.display().to_string())
        .unwrap_or_default(),
      sqlite_paths
        .as_ref()
        .map(|paths| paths.legacy_path.display().to_string())
        .unwrap_or_default(),
      nats_url,
      nats_store_dir.display(),
      manifest.database_backend,
      log_path.display(),
      worker_log_path.display(),
      nats_log_path.display(),
      postgres_log_path.display()
    ),
  );

  let mut children = Vec::new();
  let database_url = if manifest.database_backend == "postgres" {
    set_startup_detail(window, "Launching bundled database...");
    let postgres_port = get_free_port()?;
    set_startup_detail(window, &format!("Allocated local database port {postgres_port}."));
    let postgres_data_dir = data_root.join("postgres").join("data");
    let postgres_socket_dir = std::env::temp_dir().join(format!("metacells-pg-{postgres_port}"));
    fs::create_dir_all(&postgres_socket_dir)
      .map_err(|error| format!("Failed to create Postgres socket dir: {error}"))?;
    set_startup_detail(window, "Prepared database socket directory.");
    let postgres_child = spawn_postgres_process(
      &runtime_root,
      &manifest,
      &postgres_data_dir,
      &postgres_socket_dir,
      postgres_port,
      &postgres_log_path,
    )?;
    set_startup_detail(window, "Bundled database process started.");
    set_startup_detail(window, "Waiting for database TCP readiness...");
    wait_for_tcp("127.0.0.1", postgres_port, STARTUP_TIMEOUT)?;
    set_startup_detail(window, "Bundled database is ready.");
    children.push(postgres_child);
    Some(format!("postgresql://metacells@127.0.0.1:{postgres_port}/postgres"))
  } else {
    set_startup_detail(window, "Using bundled SQLite storage.");
    None
  };

  set_startup_detail(window, "Launching bundled broker...");
  let nats_child = spawn_nats_process(
    &nats_binary,
    &runtime_root,
    &nats_store_dir,
    nats_port,
    nats_http_port,
    &nats_log_path,
  )?;
  set_startup_detail(window, "Bundled broker process started.");
  set_startup_detail(window, "Waiting for broker TCP readiness...");
  wait_for_tcp("127.0.0.1", nats_port, STARTUP_TIMEOUT)?;
  set_startup_detail(window, "Bundled broker is ready.");
  children.push(nats_child);

  let mut web_extra_env = vec![
    ("METACELLS_ROLE", "web".to_string()),
    ("METACELLS_DESKTOP_RUNTIME", "true".to_string()),
    ("METACELLS_BILLING_DISABLED", "true".to_string()),
    ("METACELLS_JOBS_BACKEND", "jetstream".to_string()),
    ("METACELLS_NATS_URL", nats_url.clone()),
    ("NATS_URL", nats_url.clone()),
  ];
  if let Some(value) = database_url.as_ref() {
    web_extra_env.push(("METACELLS_DB_BACKEND", "postgres".to_string()));
    web_extra_env.push(("DATABASE_URL", value.clone()));
  }

  set_startup_detail(window, "Launching bundled backend...");
  let child = spawn_backend_process(
    &node_binary,
    &server_entry,
    server_entry
      .parent()
      .ok_or_else(|| String::from("Failed to resolve bundled server directory"))?,
    &app_url,
    sqlite_paths.as_ref(),
    &log_path,
    &web_extra_env,
  )?;

  set_startup_detail(window, "Bundled backend process started.");
  children.push(child);
  if !worker_entry.as_os_str().is_empty() {
    let mut worker_extra_env = vec![
      ("METACELLS_ROLE", "worker".to_string()),
      ("METACELLS_DESKTOP_RUNTIME", "true".to_string()),
      ("METACELLS_BILLING_DISABLED", "true".to_string()),
      ("METACELLS_JOBS_BACKEND", "jetstream".to_string()),
      ("METACELLS_NATS_URL", nats_url.clone()),
      ("NATS_URL", nats_url.clone()),
    ];
    if let Some(value) = database_url.as_ref() {
      worker_extra_env.push(("METACELLS_DB_BACKEND", "postgres".to_string()));
      worker_extra_env.push(("DATABASE_URL", value.clone()));
    }

    set_startup_detail(window, "Launching bundled worker...");
    let worker_child = spawn_backend_process(
      &node_binary,
      &worker_entry,
      worker_entry
        .parent()
        .ok_or_else(|| String::from("Failed to resolve bundled worker directory"))?,
      &app_url,
      sqlite_paths.as_ref(),
      &worker_log_path,
      &worker_extra_env,
    )?;
    set_startup_detail(window, "Bundled worker process started.");
    children.push(worker_child);
  } else {
    set_startup_detail(window, "No bundled worker entry configured.");
  }

  set_startup_detail(window, "Waiting for bundled backend health check...");
  wait_for_http(&app_url, STARTUP_TIMEOUT)?;
  set_startup_detail(window, "Bundled backend health check passed.");
  write_bootstrap_log(app, &format!("start_bundled_backend.ready {}", app_url));

  Ok(LaunchTarget {
    app_url,
    children,
  })
}

fn current_project_root() -> Result<PathBuf, String> {
  let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
  manifest_dir
    .parent()
    .map(Path::to_path_buf)
    .ok_or_else(|| String::from("Failed to resolve project root from CARGO_MANIFEST_DIR"))
}

fn app_data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let base_path = app
    .path()
    .app_data_dir()
    .map_err(|error| format!("Failed to resolve app data directory: {error}"))?;
  let path = if cfg!(debug_assertions) {
    base_path.join("dev-runtime")
  } else {
    base_path.join("desktop-runtime")
  };
  fs::create_dir_all(&path).map_err(|error| {
    format!(
      "Failed to create app data directory {}: {error}",
      path.display()
    )
  })?;
  Ok(path)
}

fn strip_unc_prefix(path: PathBuf) -> PathBuf {
  let s = path.to_string_lossy();
  if let Some(stripped) = s.strip_prefix("\\\\?\\") {
    PathBuf::from(stripped)
  } else {
    path
  }
}

fn resource_runtime_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let resource_dir = app
    .path()
    .resource_dir()
    .map_err(|error| format!("Failed to resolve resource directory: {error}"))?;
  let resource_dir = strip_unc_prefix(resource_dir);
  let candidates = [
    resource_dir.join("desktop-runtime"),
    resource_dir.join(".desktop-runtime"),
    resource_dir.join("_up_").join("desktop-runtime"),
    resource_dir.join("_up_").join(".desktop-runtime"),
  ];

  for candidate in candidates {
    if candidate.join("manifest.json").exists() {
      return Ok(candidate);
    }
  }

  Err(format!(
    "Failed to locate bundled desktop runtime under {}",
    resource_dir.display()
  ))
}

fn stage_runtime_root(app: &tauri::AppHandle, source_root: &Path) -> Result<PathBuf, String> {
  let data_root = app_data_root(app)?;
  let staged_root = data_root.join("bundled-runtime");
  let staging_root = data_root.join("bundled-runtime.next");
  let manifest = read_runtime_manifest(source_root)?;
  let source_manifest_path = source_root.join("manifest.json");
  let source_manifest_text = fs::read_to_string(&source_manifest_path).map_err(|error| {
    format!(
      "Failed to read bundled runtime manifest {}: {error}",
      source_manifest_path.display()
    )
  })?;

  if staged_runtime_matches(&staged_root, &manifest, &source_manifest_text) {
    return Ok(staged_root);
  }

  if staging_root.exists() {
    fs::remove_dir_all(&staging_root).map_err(|error| {
      format!(
        "Failed to clear staged runtime temp dir {}: {error}",
        staging_root.display()
      )
    })?;
  }

  copy_directory_recursive(source_root, &staging_root)?;

  if staged_root.exists() {
    fs::remove_dir_all(&staged_root).map_err(|error| {
      format!(
        "Failed to replace existing staged runtime {}: {error}",
        staged_root.display()
      )
    })?;
  }

  fs::rename(&staging_root, &staged_root).map_err(|error| {
    format!(
      "Failed to finalize staged runtime {} -> {}: {error}",
      staging_root.display(),
      staged_root.display()
    )
  })?;

  Ok(staged_root)
}

fn staged_runtime_matches(
  staged_root: &Path,
  manifest: &RuntimeManifest,
  manifest_text: &str,
) -> bool {
  let staged_manifest_path = staged_root.join("manifest.json");
  let staged_manifest_text = match fs::read_to_string(&staged_manifest_path) {
    Ok(value) => value,
    Err(_) => return false,
  };
  if staged_manifest_text != manifest_text {
    return false;
  }

  let required_paths = [
    staged_root.join(&manifest.backend_main),
    staged_root.join(&manifest.node_binary),
  ];
  if required_paths.iter().any(|path| !path.exists()) {
    return false;
  }
  if !manifest.worker_main.is_empty() && !staged_root.join(&manifest.worker_main).exists() {
    return false;
  }
  if !manifest.nats_server.is_empty() && !staged_root.join(&manifest.nats_server).exists() {
    return false;
  }
  if manifest.database_backend == "postgres" {
    if manifest.postgres_binary.is_empty() || !staged_root.join(&manifest.postgres_binary).exists() {
      return false;
    }
    if manifest.postgres_initdb.is_empty() || !staged_root.join(&manifest.postgres_initdb).exists() {
      return false;
    }
  }
  true
}

fn copy_directory_recursive(source_root: &Path, target_root: &Path) -> Result<(), String> {
  fs::create_dir_all(target_root).map_err(|error| {
    format!(
      "Failed to create staged runtime directory {}: {error}",
      target_root.display()
    )
  })?;

  for entry_result in fs::read_dir(source_root).map_err(|error| {
    format!(
      "Failed to read bundled runtime directory {}: {error}",
      source_root.display()
    )
  })? {
    let entry = entry_result.map_err(|error| {
      format!(
        "Failed to inspect bundled runtime entry under {}: {error}",
        source_root.display()
      )
    })?;
    let source_path = entry.path();
    let target_path = target_root.join(entry.file_name());
    let file_type = entry.file_type().map_err(|error| {
      format!(
        "Failed to read bundled runtime entry type {}: {error}",
        source_path.display()
      )
    })?;

    if file_type.is_dir() {
      copy_directory_recursive(&source_path, &target_path)?;
      continue;
    }

    if file_type.is_symlink() {
      copy_symlink(&source_path, &target_path)?;
      continue;
    }

    fs::copy(&source_path, &target_path).map_err(|error| {
      format!(
        "Failed to copy bundled runtime file {} -> {}: {error}",
        source_path.display(),
        target_path.display()
      )
    })?;

    let permissions = fs::metadata(&source_path)
      .map_err(|error| {
        format!(
          "Failed to read bundled runtime metadata {}: {error}",
          source_path.display()
        )
      })?
      .permissions();
    fs::set_permissions(&target_path, permissions).map_err(|error| {
      format!(
        "Failed to set bundled runtime permissions {}: {error}",
        target_path.display()
      )
    })?;
  }

  Ok(())
}

#[cfg(unix)]
fn copy_symlink(source_path: &Path, target_path: &Path) -> Result<(), String> {
  use std::os::unix::fs::symlink;

  let link_target = fs::read_link(source_path).map_err(|error| {
    format!(
      "Failed to read bundled runtime symlink {}: {error}",
      source_path.display()
    )
  })?;
  symlink(&link_target, target_path).map_err(|error| {
    format!(
      "Failed to copy bundled runtime symlink {} -> {}: {error}",
      source_path.display(),
      target_path.display()
    )
  })
}

#[cfg(windows)]
fn copy_symlink(source_path: &Path, target_path: &Path) -> Result<(), String> {
  use std::os::windows::fs::{symlink_dir, symlink_file};

  let link_target = fs::read_link(source_path).map_err(|error| {
    format!(
      "Failed to read bundled runtime symlink {}: {error}",
      source_path.display()
    )
  })?;
  let source_metadata = fs::metadata(source_path).map_err(|error| {
    format!(
      "Failed to stat bundled runtime symlink target {}: {error}",
      source_path.display()
    )
  })?;
  if source_metadata.is_dir() {
    symlink_dir(&link_target, target_path).map_err(|error| {
      format!(
        "Failed to copy bundled runtime symlink {} -> {}: {error}",
        source_path.display(),
        target_path.display()
      )
    })
  } else {
    symlink_file(&link_target, target_path).map_err(|error| {
      format!(
        "Failed to copy bundled runtime symlink {} -> {}: {error}",
        source_path.display(),
        target_path.display()
      )
    })
  }
}

fn read_runtime_manifest(runtime_root: &Path) -> Result<RuntimeManifest, String> {
  let manifest_path = runtime_root.join("manifest.json");
  let manifest_text = fs::read_to_string(&manifest_path).map_err(|error| {
    format!(
      "Failed to read runtime manifest {}: {error}",
      manifest_path.display()
    )
  })?;
  let manifest_json: serde_json::Value =
    serde_json::from_str(&manifest_text).map_err(|error| {
      format!(
        "Failed to parse runtime manifest {}: {error}",
        manifest_path.display()
      )
    })?;

  let backend_main = manifest_json
    .get("backend")
    .and_then(|backend| backend.get("main"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let node_binary = manifest_json
    .get("node")
    .and_then(|node| node.get("binary"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let worker_main = manifest_json
    .get("worker")
    .and_then(|worker| worker.get("main"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let nats_server = manifest_json
    .get("broker")
    .and_then(|broker| broker.get("natsServer"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let database_backend = manifest_json
    .get("database")
    .and_then(|database| database.get("backend"))
    .and_then(|value| value.as_str())
    .ok_or_else(|| String::from("Runtime manifest is missing database.backend"))?
    .trim()
    .to_lowercase();
  let postgres_binary = manifest_json
    .get("database")
    .and_then(|database| database.get("postgres"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let postgres_initdb = manifest_json
    .get("database")
    .and_then(|database| database.get("initdb"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let postgres_lib_dir = manifest_json
    .get("database")
    .and_then(|database| database.get("libDir"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let postgres_pkglib_dir = manifest_json
    .get("database")
    .and_then(|database| database.get("pkglibDir"))
    .and_then(|value| value.as_str())
    .unwrap_or("")
    .trim()
    .to_string();

  if backend_main.is_empty() {
    return Err(String::from("Runtime manifest is missing backend.main"));
  }
  if node_binary.is_empty() {
    return Err(String::from("Runtime manifest is missing node.binary"));
  }
  if database_backend != "postgres" && database_backend != "sqlite" {
    return Err(format!(
      "Runtime manifest database.backend must be postgres or sqlite, got {}",
      database_backend
    ));
  }

  Ok(RuntimeManifest {
    backend_main,
    node_binary,
    worker_main,
    nats_server,
    database_backend,
    postgres_binary,
    postgres_initdb,
    postgres_lib_dir,
    postgres_pkglib_dir,
  })
}

fn resolve_dev_node_binary() -> PathBuf {
  std::env::var("METACELLS_NODE_BINARY")
    .ok()
    .filter(|value| !value.trim().is_empty())
    .map(PathBuf::from)
    .unwrap_or_else(|| PathBuf::from("node"))
}

fn spawn_backend_process(
  node_binary: &Path,
  server_entry: &Path,
  cwd: &Path,
  app_url: &str,
  sqlite_paths: Option<&SqlitePaths>,
  log_path: &Path,
  extra_env: &[(&str, String)],
) -> Result<Child, String> {
  let mut command = Command::new(node_binary);
  command.arg(server_entry);
  command.current_dir(cwd);
  command.env("PWD", cwd);
  command.env("PORT", app_url_port(app_url)?.to_string());
  if let Some(paths) = sqlite_paths {
    command.env("SQLITE_STATE_PATH", &paths.state_path);
    command.env("SQLITE_RUNTIME_PATH", &paths.runtime_path);
    command.env("SQLITE_PATH", &paths.legacy_path);
  }
  command.env("BIND_IP", "127.0.0.1");
  command.stdin(Stdio::null());
  for (name, value) in extra_env.iter() {
    command.env(name, value);
  }

  let log_file = fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(log_path)
    .map_err(|error| format!("Failed to open log file {}: {error}", log_path.display()))?;
  let stderr_log = log_file
    .try_clone()
    .map_err(|error| format!("Failed to clone log file handle: {error}"))?;
  command.stdout(Stdio::from(log_file));
  command.stderr(Stdio::from(stderr_log));

  command
    .spawn()
    .map_err(|error| format!("Failed to spawn backend process {}: {error}", node_binary.display()))
}

fn postgres_library_path(runtime_root: &Path, manifest: &RuntimeManifest) -> String {
  let mut paths = Vec::new();
  if !manifest.postgres_lib_dir.is_empty() {
    paths.push(runtime_root.join(&manifest.postgres_lib_dir));
  }
  if !manifest.postgres_pkglib_dir.is_empty() {
    paths.push(runtime_root.join(&manifest.postgres_pkglib_dir));
  }
  paths
    .into_iter()
    .map(|path| path.display().to_string())
    .collect::<Vec<_>>()
    .join(":")
}

fn apply_postgres_runtime_env(command: &mut Command, runtime_root: &Path, manifest: &RuntimeManifest) {
  let library_path = postgres_library_path(runtime_root, manifest);
  if !library_path.is_empty() {
    command.env("DYLD_LIBRARY_PATH", &library_path);
    command.env("LD_LIBRARY_PATH", &library_path);
  }
}

fn patch_postgres_share_library_paths(runtime_root: &Path, manifest: &RuntimeManifest) -> Result<(), String> {
  if manifest.postgres_lib_dir.is_empty() {
    return Ok(());
  }
  let share_dir = runtime_root.join("postgres").join("share");
  if !share_dir.exists() {
    return Ok(());
  }
  let lib_dir = runtime_root.join(&manifest.postgres_lib_dir);
  let replacement = format!("{}/", lib_dir.display());
  let mut stack = vec![share_dir];

  while let Some(current_path) = stack.pop() {
    let entries = fs::read_dir(&current_path)
      .map_err(|error| format!("Failed to read Postgres share dir {}: {error}", current_path.display()))?;
    for entry in entries {
      let entry = entry.map_err(|error| format!("Failed to read Postgres share entry: {error}"))?;
      let entry_path = entry.path();
      let file_type = entry
        .file_type()
        .map_err(|error| format!("Failed to inspect Postgres share entry {}: {error}", entry_path.display()))?;
      if file_type.is_dir() {
        stack.push(entry_path);
        continue;
      }
      if !file_type.is_file() {
        continue;
      }
      let source = match fs::read_to_string(&entry_path) {
        Ok(value) => value,
        Err(_) => continue,
      };
      if !source.contains("$libdir/") {
        continue;
      }
      let patched = source.replace("$libdir/", &replacement);
      fs::write(&entry_path, patched)
        .map_err(|error| format!("Failed to patch Postgres share file {}: {error}", entry_path.display()))?;
    }
  }

  Ok(())
}

fn ensure_postgres_fixed_runtime_links(runtime_root: &Path) -> Result<(), String> {
  #[cfg(unix)]
  {
    let links = [
      (POSTGRES_FIXED_LIB_DIR, runtime_root.join("postgres").join("lib")),
      (POSTGRES_FIXED_SHARE_DIR, runtime_root.join("postgres").join("share")),
    ];
    for (link_path, target_path) in links {
      let link = Path::new(link_path);
      if link.exists() || link.symlink_metadata().is_ok() {
        fs::remove_file(link)
          .map_err(|error| format!("Failed to remove stale Postgres runtime link {}: {error}", link.display()))?;
      }
      unix_fs::symlink(&target_path, link).map_err(|error| {
        format!(
          "Failed to create Postgres runtime link {} -> {}: {error}",
          link.display(),
          target_path.display()
        )
      })?;
    }
  }
  Ok(())
}

fn make_executable_if_needed(path: &Path) -> Result<(), String> {
  #[cfg(unix)]
  {
    let metadata = fs::metadata(path)
      .map_err(|error| format!("Failed to inspect executable {}: {error}", path.display()))?;
    let mut permissions = metadata.permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(path, permissions)
      .map_err(|error| format!("Failed to set executable permissions {}: {error}", path.display()))?;
  }
  Ok(())
}

fn materialize_postgres_binary(
  runtime_root: &Path,
  manifest_relative_path: &str,
  data_dir: &Path,
) -> Result<PathBuf, String> {
  let source_path = runtime_root.join(manifest_relative_path);
  if !manifest_relative_path.ends_with(".masked") {
    return Ok(source_path);
  }
  let file_name = source_path
    .file_name()
    .and_then(|value| value.to_str())
    .unwrap_or("postgres-bin")
    .trim_end_matches(".masked")
    .to_string();
  let target_dir = data_dir
    .parent()
    .ok_or_else(|| format!("Failed to resolve Postgres data parent {}", data_dir.display()))?
    .join("bin");
  fs::create_dir_all(&target_dir)
    .map_err(|error| format!("Failed to create Postgres bin dir {}: {error}", target_dir.display()))?;
  let target_path = target_dir.join(file_name);

  let mut bytes = fs::read(&source_path)
    .map_err(|error| format!("Failed to read bundled Postgres binary {}: {error}", source_path.display()))?;
  for byte in bytes.iter_mut() {
    *byte ^= 0xff;
  }
  fs::write(&target_path, bytes)
    .map_err(|error| format!("Failed to write Postgres binary {}: {error}", target_path.display()))?;
  make_executable_if_needed(&target_path)?;
  Ok(target_path)
}

fn ensure_postgres_data_dir(
  runtime_root: &Path,
  manifest: &RuntimeManifest,
  data_dir: &Path,
  log_path: &Path,
) -> Result<(), String> {
  ensure_postgres_fixed_runtime_links(runtime_root)?;
  if data_dir.join("PG_VERSION").exists() {
    return Ok(());
  }
  fs::create_dir_all(data_dir)
    .map_err(|error| format!("Failed to create Postgres data dir {}: {error}", data_dir.display()))?;
  patch_postgres_share_library_paths(runtime_root, manifest)?;

  let initdb_binary = materialize_postgres_binary(runtime_root, &manifest.postgres_initdb, data_dir)?;
  let mut command = Command::new(&initdb_binary);
  command.arg("-D");
  command.arg(data_dir);
  command.arg("-L");
  command.arg(runtime_root.join("postgres").join("share"));
  command.arg("-A");
  command.arg("trust");
  command.arg("-U");
  command.arg("metacells");
  command.arg("--encoding=UTF8");
  command.arg("--locale=C");
  command.stdin(Stdio::null());
  apply_postgres_runtime_env(&mut command, runtime_root, manifest);

  let log_file = fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(log_path)
    .map_err(|error| format!("Failed to open log file {}: {error}", log_path.display()))?;
  let stderr_log = log_file
    .try_clone()
    .map_err(|error| format!("Failed to clone log file handle: {error}"))?;
  command.stdout(Stdio::from(log_file));
  command.stderr(Stdio::from(stderr_log));

  let status = command
    .status()
    .map_err(|error| format!("Failed to run Postgres initdb {}: {error}", initdb_binary.display()))?;
  if status.success() {
    Ok(())
  } else {
    Err(format!("Postgres initdb failed with status {status}"))
  }
}

fn spawn_postgres_process(
  runtime_root: &Path,
  manifest: &RuntimeManifest,
  data_dir: &Path,
  socket_dir: &Path,
  port: u16,
  log_path: &Path,
) -> Result<Child, String> {
  ensure_postgres_data_dir(runtime_root, manifest, data_dir, log_path)?;

  let postgres_binary = materialize_postgres_binary(runtime_root, &manifest.postgres_binary, data_dir)?;
  let mut command = Command::new(&postgres_binary);
  command.arg("-D");
  command.arg(data_dir);
  command.arg("-h");
  command.arg("127.0.0.1");
  command.arg("-p");
  command.arg(port.to_string());
  command.arg("-k");
  command.arg(socket_dir);
  command.stdin(Stdio::null());
  apply_postgres_runtime_env(&mut command, runtime_root, manifest);

  let log_file = fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(log_path)
    .map_err(|error| format!("Failed to open log file {}: {error}", log_path.display()))?;
  let stderr_log = log_file
    .try_clone()
    .map_err(|error| format!("Failed to clone log file handle: {error}"))?;
  command.stdout(Stdio::from(log_file));
  command.stderr(Stdio::from(stderr_log));

  command
    .spawn()
    .map_err(|error| format!("Failed to spawn Postgres {}: {error}", postgres_binary.display()))
}

fn spawn_nats_process(
  nats_binary: &Path,
  cwd: &Path,
  store_dir: &Path,
  port: u16,
  http_port: u16,
  log_path: &Path,
) -> Result<Child, String> {
  let mut command = Command::new(nats_binary);
  command.current_dir(cwd);
  command.arg("--jetstream");
  command.arg("--addr");
  command.arg("127.0.0.1");
  command.arg("--port");
  command.arg(port.to_string());
  command.arg("--http_port");
  command.arg(http_port.to_string());
  command.arg("--store_dir");
  command.arg(store_dir);
  command.stdin(Stdio::null());

  let log_file = fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(log_path)
    .map_err(|error| format!("Failed to open log file {}: {error}", log_path.display()))?;
  let stderr_log = log_file
    .try_clone()
    .map_err(|error| format!("Failed to clone log file handle: {error}"))?;
  command.stdout(Stdio::from(log_file));
  command.stderr(Stdio::from(stderr_log));

  command
    .spawn()
    .map_err(|error| format!("Failed to spawn NATS server {}: {error}", nats_binary.display()))
}

fn app_url_port(app_url: &str) -> Result<u16, String> {
  let suffix = app_url
    .rsplit(':')
    .next()
    .ok_or_else(|| format!("Invalid app URL: {app_url}"))?;
  suffix
    .parse::<u16>()
    .map_err(|error| format!("Invalid app URL port in {app_url}: {error}"))
}

fn get_free_port() -> Result<u16, String> {
  let listener = TcpListener::bind("127.0.0.1:0")
    .map_err(|error| format!("Failed to allocate free port: {error}"))?;
  let port = listener
    .local_addr()
    .map_err(|error| format!("Failed to inspect free port: {error}"))?
    .port();
  drop(listener);
  Ok(port)
}

fn wait_for_tcp(host: &str, port: u16, timeout: Duration) -> Result<(), String> {
  let deadline = Instant::now() + timeout;
  while Instant::now() < deadline {
    if TcpStream::connect((host, port)).is_ok() {
      return Ok(());
    }
    thread::sleep(Duration::from_millis(250));
  }
  Err(format!("Timed out waiting for tcp://{host}:{port}"))
}

fn wait_for_http(url: &str, timeout: Duration) -> Result<(), String> {
  let deadline = Instant::now() + timeout;
  while Instant::now() < deadline {
    if probe_http(url).unwrap_or(false) {
      return Ok(());
    }
    thread::sleep(Duration::from_millis(750));
  }
  Err(format!("Timed out waiting for {url}"))
}

fn probe_http(url: &str) -> Result<bool, String> {
  let (host, port, path) = parse_http_url(url)?;
  let mut stream = TcpStream::connect((host.as_str(), port)).map_err(|error| error.to_string())?;
  stream
    .set_read_timeout(Some(Duration::from_secs(1)))
    .map_err(|error| error.to_string())?;
  stream
    .set_write_timeout(Some(Duration::from_secs(1)))
    .map_err(|error| error.to_string())?;

  let request = format!(
    "GET {} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
    path, host, port
  );
  stream
    .write_all(request.as_bytes())
    .map_err(|error| error.to_string())?;

  let mut response = String::new();
  stream
    .read_to_string(&mut response)
    .map_err(|error| error.to_string())?;
  let status_line = response.lines().next().unwrap_or("");
  Ok(status_line.contains(" 200 ") || status_line.contains(" 204 ") || status_line.contains(" 304 "))
}

fn parse_http_url(url: &str) -> Result<(String, u16, String), String> {
  let trimmed = url.trim();
  let without_scheme = trimmed
    .strip_prefix("http://")
    .ok_or_else(|| format!("Only http:// URLs are supported: {trimmed}"))?;
  let mut parts = without_scheme.splitn(2, '/');
  let host_port = parts.next().unwrap_or("");
  let path = format!("/{}", parts.next().unwrap_or(""));
  let mut host_port_parts = host_port.splitn(2, ':');
  let host = host_port_parts.next().unwrap_or("").trim().to_string();
  let port = host_port_parts
    .next()
    .unwrap_or("80")
    .parse::<u16>()
    .map_err(|error| format!("Invalid port in {trimmed}: {error}"))?;
  if host.is_empty() {
    return Err(format!("Invalid host in {trimmed}"));
  }
  Ok((host, port, path))
}

fn set_startup_detail(window: &WebviewWindow, detail: &str) {
  let script = format!(
    "if (window.__METACELLS_SET_DETAIL__) window.__METACELLS_SET_DETAIL__({});",
    json!(detail)
  );
  let _ = window.eval(&script);
}

fn navigate_window(window: &WebviewWindow, url: &str) -> Result<(), String> {
  window
    .eval(&format!("window.location.replace({});", json!(url)))
    .map_err(|error| format!("Failed to navigate to {url}: {error}"))
}

fn show_error(window: &WebviewWindow, message: &str) {
  let script = format!(
    "document.body.innerHTML = '<main><h1>MetaCells failed to start</h1><pre id=\"startup-error\"></pre></main>'; var output = document.getElementById('startup-error'); if (output) output.textContent = {};",
    json!(message)
  );
  let _ = window.eval(&script);
}

fn write_bootstrap_log(app: &tauri::AppHandle, line: &str) {
  let timestamp = chrono_like_now_iso();
  let message = format!("[{}] {}\n", timestamp, line);
  let logs_dir = app_data_root(app)
    .map(|path| path.join("logs"))
    .ok();
  let Some(logs_dir) = logs_dir else {
    return;
  };
  if fs::create_dir_all(&logs_dir).is_err() {
    return;
  }
  let log_path = logs_dir.join("desktop-bootstrap-tauri.log");
  let file_result = fs::OpenOptions::new()
    .create(true)
    .append(true)
    .open(&log_path);
  let Ok(mut file) = file_result else {
    return;
  };
  let _ = file.write_all(message.as_bytes());
}

fn chrono_like_now_iso() -> String {
  let now = std::time::SystemTime::now();
  let datetime: chrono_stub::DateTime = now.into();
  datetime.to_iso_string()
}

mod chrono_stub {
  use std::time::{SystemTime, UNIX_EPOCH};

  pub struct DateTime {
    millis_since_epoch: u128,
  }

  impl From<SystemTime> for DateTime {
    fn from(value: SystemTime) -> Self {
      let millis_since_epoch = value
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
      Self { millis_since_epoch }
    }
  }

  impl DateTime {
    pub fn to_iso_string(&self) -> String {
      format!("{}ms", self.millis_since_epoch)
    }
  }
}

fn terminate_child(child: &mut Child) {
  if child.try_wait().ok().flatten().is_some() {
    return;
  }
  let _ = child.kill();
  let _ = child.wait();
}
