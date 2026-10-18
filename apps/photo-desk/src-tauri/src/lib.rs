//! Photo Desk shell: spawns the local MediaTuna CLI (node index.js photos ...) for
//! classify runs and for the loopback viewer API. No network of its own.
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
struct Procs { viewer: Mutex<Option<Child>>, run: Mutex<Option<Child>>, cancelled: Mutex<bool> }

fn repo_root() -> PathBuf {
    if let Ok(p) = std::env::var("MEDIATUNA_REPO") { return PathBuf::from(p); }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("..")
}
fn cli_path() -> PathBuf { repo_root().join("index.js") }

fn node_cmd(args: &[String], cwd: &PathBuf) -> Command {
    let mut c = Command::new(std::env::var("MEDIATUNA_NODE").unwrap_or_else(|_| "node".into()));
    c.arg(cli_path()).args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).creation_flags(CREATE_NO_WINDOW).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Serialize)]
struct RepoInfo { repo: String, cli: String, cli_exists: bool, default_out: Option<String>, default_root: Option<String> }

#[tauri::command]
fn repo_info() -> RepoInfo {
    let cli = cli_path();
    RepoInfo { repo: repo_root().display().to_string(), cli_exists: cli.exists(), cli: cli.display().to_string(), default_out: std::env::var("PHOTO_DESK_OUT").ok(), default_root: std::env::var("PHOTO_DESK_ROOT").ok() }
}

#[derive(Serialize, Deserialize, Clone)]
struct ViewerInfo { url: String, token: String }

#[tauri::command]
async fn start_viewer(out: String, procs: State<'_, Procs>) -> Result<ViewerInfo, String> {
    let mut guard = procs.viewer.lock().unwrap();
    if let Some(mut old) = guard.take() { kill_tree(&mut old); }
    let outp = PathBuf::from(&out);
    let mut child = node_cmd(&["photos".into(), "view".into(), "--out".into(), out.clone(), "--app".into()], &outp)
        .spawn().map_err(|e| format!("cannot start node: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() { use std::io::Read; let _ = e.read_to_string(&mut err); }
            return Err(if err.is_empty() { "viewer exited".into() } else { err });
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) {
            if v["event"] == "viewer" {
                let info = ViewerInfo { url: v["url"].as_str().unwrap_or("").into(), token: v["token"].as_str().unwrap_or("").into() };
                std::thread::spawn(move || { for _ in reader.lines() {} }); // drain
                *guard = Some(child);
                return Ok(info);
            }
        }
    }
}

#[derive(Deserialize)]
struct PreflightOpts { root: String, out: String, threshold: f64, no_ollama: bool, model: Option<String>, limit: u32, categories: Option<String> }

/// Checks before Start: runs `mediatuna photos preflight` (reads no photo content) and returns its JSON.
#[tauri::command]
async fn preflight(opts: PreflightOpts) -> Result<serde_json::Value, String> {
    let mut a: Vec<String> = vec!["photos".into(), "preflight".into(), opts.root.clone(), "--out".into(), opts.out.clone(), "--threshold".into(), format!("{}", opts.threshold)];
    if opts.no_ollama { a.push("--no-ollama".into()); }
    if let Some(m) = opts.model.as_ref().filter(|m| !m.is_empty()) { a.push("--model".into()); a.push(m.clone()); }
    if opts.limit > 0 { a.push("--limit".into()); a.push(opts.limit.to_string()); }
    if let Some(c) = opts.categories.as_ref().filter(|c| !c.is_empty()) { a.push("--categories".into()); a.push(c.clone()); }
    let cwd = std::env::temp_dir();
    let out = node_cmd(&a, &cwd).output().map_err(|e| format!("cannot start node ({}): {e}", cli_path().display()))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().rev().find(|l| l.trim_start().starts_with('{')).unwrap_or("");
    serde_json::from_str(line).map_err(|_| {
        let err = String::from_utf8_lossy(&out.stderr);
        format!("pre-flight failed: {}", if err.trim().is_empty() { stdout.trim().to_string() } else { err.trim().to_string() })
    })
}

#[derive(Deserialize)]
struct RunOpts { root: String, out: String, threshold: f64, no_ollama: bool, model: Option<String>, detail: Vec<String>, limit: u32, categories: Option<String>, reclassify: bool }

#[derive(Serialize, Clone)]
struct RunLine { stream: &'static str, line: String }
#[derive(Serialize, Clone)]
struct RunExit { code: Option<i32>, cancelled: bool }

fn run_args(o: &RunOpts) -> Vec<String> {
    let mut a: Vec<String> = vec!["photos".into(), o.root.clone(), "--out".into(), o.out.clone(), "--threshold".into(), format!("{}", o.threshold)];
    if o.no_ollama { a.push("--no-ollama".into()); }
    if let Some(m) = o.model.as_ref().filter(|m| !m.is_empty()) { a.push("--model".into()); a.push(m.clone()); }
    if !o.detail.is_empty() { a.push("--detail".into()); a.push(o.detail.join(",")); }
    if o.limit > 0 { a.push("--limit".into()); a.push(o.limit.to_string()); }
    if let Some(c) = o.categories.as_ref().filter(|c| !c.is_empty()) { a.push("--categories".into()); a.push(c.clone()); }
    if o.reclassify { a.push("--reclassify".into()); }
    a
}

#[tauri::command]
fn start_run(opts: RunOpts, app: AppHandle, procs: State<Procs>) -> Result<Vec<String>, String> {
    let mut guard = procs.run.lock().unwrap();
    if guard.is_some() { return Err("a run is already active".into()); }
    std::fs::create_dir_all(&opts.out).map_err(|e| e.to_string())?;
    let args = run_args(&opts);
    let mut child = node_cmd(&args, &PathBuf::from(&opts.out)).spawn().map_err(|e| format!("cannot start node: {e}"))?;
    *procs.cancelled.lock().unwrap() = false;
    for (stream, pipe) in [("stdout", child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)), ("stderr", child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>))] {
        if let Some(p) = pipe {
            let app = app.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(p).lines().map_while(Result::ok) { let _ = app.emit("run-line", RunLine { stream, line }); }
            });
        }
    }
    *guard = Some(child);
    drop(guard);
    let app2 = app.clone();
    std::thread::spawn(move || {
        use tauri::Manager;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let procs = app2.state::<Procs>();
            let mut g = procs.run.lock().unwrap();
            let done = match g.as_mut() { Some(c) => c.try_wait().ok().flatten(), None => break };
            if let Some(status) = done {
                *g = None;
                let cancelled = *procs.cancelled.lock().unwrap();
                let _ = app2.emit("run-exit", RunExit { code: status.code(), cancelled });
                break;
            }
        }
    });
    Ok(args)
}

/// Pause and cancel both stop the process tree (node + python). Runs are resumable:
/// CLIP skips rows already in the JSONL and Ollama answers are cached, so "resume" just restarts.
#[tauri::command]
fn stop_run(procs: State<Procs>) -> Result<(), String> {
    *procs.cancelled.lock().unwrap() = true;
    let mut g = procs.run.lock().unwrap();
    if let Some(c) = g.as_mut() { kill_tree(c); }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Procs::default())
        .invoke_handler(tauri::generate_handler![repo_info, start_viewer, start_run, stop_run, preflight])
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::Destroyed = e {
                use tauri::Manager;
                let p = w.state::<Procs>();
                if let Some(mut c) = p.viewer.lock().unwrap().take() { kill_tree(&mut c); }
                if let Some(mut c) = p.run.lock().unwrap().take() { kill_tree(&mut c); };
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Photo Desk");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn args_are_built_without_shell() {
        let o = RunOpts { root: "C:/p hotos".into(), out: "C:/o".into(), threshold: 0.45, no_ollama: true, model: Some("gemma4:12b".into()), detail: vec!["check".into(), "document".into()], limit: 5, categories: None, reclassify: true };
        assert_eq!(run_args(&o), vec!["photos", "C:/p hotos", "--out", "C:/o", "--threshold", "0.45", "--no-ollama", "--model", "gemma4:12b", "--detail", "check,document", "--limit", "5", "--reclassify"]);
    }
}
