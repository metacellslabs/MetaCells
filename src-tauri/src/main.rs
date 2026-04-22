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
use tauri::{Manager, RunEvent, WebviewWindow};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);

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

fn main() {
  let app = tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      clipboard_read_text,
      clipboard_write_text
    ])
    .manage(Arc::new(RuntimeState::default()))
    .setup(|app| {
      let window = app
        .get_webview_window("main")
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "main window missing"))?;
      let app_handle = app.handle().clone();
      let runtime_state = app.state::<Arc<RuntimeState>>().inner().clone();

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
      wait_for_http(&url, STARTUP_TIMEOUT)?;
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
  let server_entry = project_root.join("server.js");
  if !server_entry.exists() {
    return Err(format!("Missing dev server entry: {}", server_entry.display()));
  }

  let app_port = get_free_port()?;
  let app_url = format!("http://127.0.0.1:{app_port}");
  let data_root = app_data_root(app)?;
  let logs_dir = data_root.join("logs");
  fs::create_dir_all(&logs_dir)
    .map_err(|error| format!("Failed to create logs dir: {error}"))?;
  let sqlite_legacy_path = data_root.join("metacells.db");
  let sqlite_state_path = data_root.join("metacells-state.db");
  let sqlite_runtime_path = data_root.join("metacells-runtime.db");
  let log_path = logs_dir.join("tauri-backend-dev.log");
  let node_binary = resolve_dev_node_binary();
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
      sqlite_state_path.display(),
      sqlite_runtime_path.display(),
      sqlite_legacy_path.display(),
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
    &sqlite_state_path,
    &sqlite_runtime_path,
    &sqlite_legacy_path,
    &log_path,
    &[],
  )?;

  wait_for_http(&app_url, STARTUP_TIMEOUT)?;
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
  set_startup_detail(window, "Refreshing bundled runtime...");
  let runtime_root = stage_runtime_root(app, &source_runtime_root)?;
  let manifest = read_runtime_manifest(&runtime_root)?;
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

  let app_port = get_free_port()?;
  let app_url = format!("http://127.0.0.1:{app_port}");
  let nats_port = get_free_port()?;
  let nats_http_port = get_free_port()?;
  let nats_url = format!("nats://127.0.0.1:{nats_port}");
  let data_root = app_data_root(app)?;
  let logs_dir = data_root.join("logs");
  fs::create_dir_all(&logs_dir)
    .map_err(|error| format!("Failed to create logs dir: {error}"))?;
  let sqlite_legacy_path = data_root.join("metacells.db");
  let sqlite_state_path = data_root.join("metacells-state.db");
  let sqlite_runtime_path = data_root.join("metacells-runtime.db");
  let nats_store_dir = data_root.join("nats").join("jetstream");
  fs::create_dir_all(&nats_store_dir)
    .map_err(|error| format!("Failed to create NATS store dir: {error}"))?;
  let log_path = logs_dir.join("tauri-backend.log");
  let worker_log_path = logs_dir.join("tauri-worker.log");
  let nats_log_path = logs_dir.join("tauri-nats.log");
  write_bootstrap_log(
    app,
    &format!(
      "start_bundled_backend source_runtime={} staged_runtime={} node={} server={} worker={} nats={} cwd={} url={} sqlite_state={} sqlite_runtime={} sqlite_legacy={} nats_url={} nats_store={} log={} worker_log={} nats_log={}",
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
      sqlite_state_path.display(),
      sqlite_runtime_path.display(),
      sqlite_legacy_path.display(),
      nats_url,
      nats_store_dir.display(),
      log_path.display(),
      worker_log_path.display(),
      nats_log_path.display()
    ),
  );

  set_startup_detail(window, "Launching bundled broker...");
  let nats_child = spawn_nats_process(
    &nats_binary,
    &runtime_root,
    &nats_store_dir,
    nats_port,
    nats_http_port,
    &nats_log_path,
  )?;
  wait_for_tcp("127.0.0.1", nats_port, STARTUP_TIMEOUT)?;

  set_startup_detail(window, "Launching bundled backend...");
  let child = spawn_backend_process(
    &node_binary,
    &server_entry,
    server_entry
      .parent()
      .ok_or_else(|| String::from("Failed to resolve bundled server directory"))?,
    &app_url,
    &sqlite_state_path,
    &sqlite_runtime_path,
    &sqlite_legacy_path,
    &log_path,
    &[
      ("METACELLS_ROLE", "web".to_string()),
      ("METACELLS_JOBS_BACKEND", "jetstream".to_string()),
      ("METACELLS_NATS_URL", nats_url.clone()),
      ("NATS_URL", nats_url.clone()),
    ],
  )?;

  let mut children = vec![nats_child, child];
  if !worker_entry.as_os_str().is_empty() {
    set_startup_detail(window, "Launching bundled worker...");
    let worker_child = spawn_backend_process(
      &node_binary,
      &worker_entry,
      worker_entry
        .parent()
        .ok_or_else(|| String::from("Failed to resolve bundled worker directory"))?,
      &app_url,
      &sqlite_state_path,
      &sqlite_runtime_path,
      &sqlite_legacy_path,
      &worker_log_path,
      &[
        ("METACELLS_ROLE", "worker".to_string()),
        ("METACELLS_JOBS_BACKEND", "jetstream".to_string()),
        ("METACELLS_NATS_URL", nats_url.clone()),
        ("NATS_URL", nats_url.clone()),
      ],
    )?;
    children.push(worker_child);
  }

  wait_for_http(&app_url, STARTUP_TIMEOUT)?;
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

  if backend_main.is_empty() {
    return Err(String::from("Runtime manifest is missing backend.main"));
  }
  if node_binary.is_empty() {
    return Err(String::from("Runtime manifest is missing node.binary"));
  }

  Ok(RuntimeManifest {
    backend_main,
    node_binary,
    worker_main,
    nats_server,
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
  sqlite_state_path: &Path,
  sqlite_runtime_path: &Path,
  sqlite_legacy_path: &Path,
  log_path: &Path,
  extra_env: &[(&str, String)],
) -> Result<Child, String> {
  let mut command = Command::new(node_binary);
  command.arg(server_entry);
  command.current_dir(cwd);
  command.env("PORT", app_url_port(app_url)?.to_string());
  command.env("SQLITE_STATE_PATH", sqlite_state_path);
  command.env("SQLITE_RUNTIME_PATH", sqlite_runtime_path);
  command.env("SQLITE_PATH", sqlite_legacy_path);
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
