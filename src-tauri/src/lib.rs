use axum::{
    extract::{DefaultBodyLimit, Path as AxumPath, State as AxumState},
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    convert::Infallible,
    fs,
    net::SocketAddr,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::broadcast;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use tower_http::{
    cors::{Any, CorsLayer},
    services::ServeDir,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct SseBroadcastMsg {
    pub event: String,
    pub data: String,
}

#[derive(Clone)]
pub struct SharedServerState {
    pub save_file: PathBuf,
    pub assets_dir: PathBuf,
    pub version: Arc<AtomicU64>,
    pub tx: broadcast::Sender<SseBroadcastMsg>,
    pub port: u16,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct HotkeyBinding {
    pub accelerator: String,
    pub action: String,
}

#[derive(Serialize)]
pub struct HotkeyResult {
    pub accelerator: String,
    pub ok: bool,
}

fn is_valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())
}

async fn api_ping(AxumState(state): AxumState<SharedServerState>) -> impl IntoResponse {
    let v = state.version.load(Ordering::Relaxed);
    Json(json!({ "ok": true, "version": v, "format": "v2" }))
}

async fn api_get_project(AxumState(state): AxumState<SharedServerState>) -> Response {
    match tokio::fs::read(&state.save_file).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                ("content-type", "application/json"),
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "no avatar saved yet" })),
        )
            .into_response(),
    }
}

async fn api_put_project(
    AxumState(state): AxumState<SharedServerState>,
    body: String,
) -> Response {
    let parsed: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "bad json" }))).into_response()
        }
    };

    let is_v2 = parsed.get("format").and_then(|f| f.as_str()) == Some("easytuber-v2");
    let project_obj = if is_v2 {
        parsed.get("project")
    } else {
        Some(&parsed)
    };

    if project_obj.and_then(|p| p.get("parts")).is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "not an EASY-TUBER project" })),
        )
            .into_response();
    }

    if is_v2 {
        if let Some(assets) = parsed.get("assets").and_then(|a| a.as_object()) {
            let _ = tokio::fs::create_dir_all(&state.assets_dir).await;
            for (hash, val) in assets {
                let lower = hash.to_ascii_lowercase();
                if is_valid_hash(&lower) {
                    if let Some(data_url) = val.as_str() {
                        if data_url.starts_with("data:") {
                            let file = state.assets_dir.join(format!("{lower}.asset"));
                            if !file.exists() {
                                let _ = tokio::fs::write(file, data_url).await;
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(parent) = state.save_file.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let tmp = state.save_file.with_extension("json.tmp");
    if tokio::fs::write(&tmp, body.as_bytes()).await.is_err()
        || tokio::fs::rename(&tmp, &state.save_file).await.is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to write project" })),
        )
            .into_response();
    }

    let v = state.version.fetch_add(1, Ordering::Relaxed) + 1;
    let saved_at = project_obj
        .and_then(|p| p.get("savedAt"))
        .and_then(|s| s.as_u64())
        .unwrap_or(0);
    let _ = state.tx.send(SseBroadcastMsg {
        event: "project".to_string(),
        data: json!({ "version": v, "savedAt": saved_at }).to_string(),
    });

    (StatusCode::OK, Json(json!({ "ok": true, "version": v }))).into_response()
}

async fn api_get_asset(
    AxumState(state): AxumState<SharedServerState>,
    AxumPath(hash): AxumPath<String>,
) -> Response {
    let lower = hash.to_ascii_lowercase();
    if !is_valid_hash(&lower) {
        return (StatusCode::BAD_REQUEST, "Invalid hash").into_response();
    }
    let file = state.assets_dir.join(format!("{lower}.asset"));
    match tokio::fs::read_to_string(file).await {
        Ok(data_url) => (
            StatusCode::OK,
            [
                ("content-type", "text/plain; charset=utf-8"),
                ("cache-control", "public, max-age=31536000, immutable"),
                ("x-content-type-options", "nosniff"),
            ],
            data_url,
        )
            .into_response(),
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "asset not found" })),
        )
            .into_response(),
    }
}

async fn api_put_asset(
    AxumState(state): AxumState<SharedServerState>,
    AxumPath(hash): AxumPath<String>,
    body: String,
) -> Response {
    let lower = hash.to_ascii_lowercase();
    if !is_valid_hash(&lower) || !body.starts_with("data:image/") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid asset" })),
        )
            .into_response();
    }
    let _ = tokio::fs::create_dir_all(&state.assets_dir).await;
    let file = state.assets_dir.join(format!("{lower}.asset"));
    let _ = tokio::fs::write(&file, body.as_bytes()).await;
    (StatusCode::OK, Json(json!({ "ok": true, "hash": lower }))).into_response()
}

async fn api_live(
    AxumState(state): AxumState<SharedServerState>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let _ = state.tx.send(SseBroadcastMsg {
        event: "live".to_string(),
        data: payload.to_string(),
    });
    StatusCode::NO_CONTENT
}

async fn api_events(
    AxumState(state): AxumState<SharedServerState>,
    _headers: HeaderMap,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.tx.subscribe();
    let ver = state.version.load(Ordering::Relaxed);
    let initial = tokio_stream::once(Ok(Event::default()
        .event("hello")
        .retry(Duration::from_millis(1000))
        .data(json!({ "version": ver }).to_string())));

    let updates = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(m) => Some(Ok(Event::default().event(m.event).data(m.data))),
        Err(_) => None,
    });

    Sse::new(initial.chain(updates)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

#[tauri::command]
fn get_obs_port(state: State<'_, SharedServerState>) -> u16 {
    state.port
}

#[tauri::command]
async fn open_stage_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("easytuber-stage") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(
        &app,
        "easytuber-stage",
        tauri::WebviewUrl::App("index.html?stage=1".into()),
    )
    .title("EASY-TUBER Stage")
    .inner_size(640.0, 720.0)
    .min_inner_size(320.0, 360.0)
    .resizable(true)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn live_update(state: State<'_, SharedServerState>, payload: Value) {
    let _ = state.tx.send(SseBroadcastMsg {
        event: "live".to_string(),
        data: payload.to_string(),
    });
}

#[tauri::command]
fn set_hotkeys(
    app: AppHandle,
    state: State<'_, SharedServerState>,
    bindings: Vec<HotkeyBinding>,
) -> Result<Vec<HotkeyResult>, String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut results = Vec::with_capacity(bindings.len());

    for b in bindings {
        let action = b.action.clone();
        let tx = state.tx.clone();
        let app_clone = app.clone();
        let ok = gs
            .on_shortcut(b.accelerator.as_str(), move |_app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    let payload = json!({ "action": action });
                    let _ = app_clone.emit("hotkey", payload.clone());
                    let _ = tx.send(SseBroadcastMsg {
                        event: "hotkey".to_string(),
                        data: payload.to_string(),
                    });
                }
            })
            .is_ok();
        results.push(HotkeyResult {
            accelerator: b.accelerator,
            ok,
        });
    }
    Ok(results)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let _ = fs::create_dir_all(&app_data);
            let save_file = app_data.join("avatar.easytuber.json");
            let assets_dir = app_data.join("assets");

            let resource_dir = [
                PathBuf::from("../dist-web"),
                PathBuf::from("dist-web"),
                app.path()
                    .resource_dir()
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join("dist-web"),
            ]
            .into_iter()
            .find(|p| p.join("index.html").exists())
            .unwrap_or_else(|| PathBuf::from("../dist-web"));

            let (tx, _rx) = broadcast::channel::<SseBroadcastMsg>(256);
            let version = Arc::new(AtomicU64::new(0));

            let (port, listener) = tauri::async_runtime::block_on(async {
                for p in 8777..8787u16 {
                    let addr = SocketAddr::from(([127, 0, 0, 1], p));
                    if let Ok(l) = tokio::net::TcpListener::bind(addr).await {
                        return (p, Some(l));
                    }
                }
                (8777, None)
            });

            let shared = SharedServerState {
                save_file,
                assets_dir,
                version,
                tx,
                port,
            };

            if let Some(listener) = listener {
                let srv_state = shared.clone();
                tauri::async_runtime::spawn(async move {
                    let cors = CorsLayer::new()
                        .allow_origin(Any)
                        .allow_methods(Any)
                        .allow_headers(Any);
                    let router = Router::new()
                        .route("/api/ping", get(api_ping))
                        .route("/api/project", get(api_get_project).put(api_put_project))
                        .route("/api/assets/:hash", get(api_get_asset).put(api_put_asset))
                        .route("/api/live", post(api_live))
                        .route("/api/events", get(api_events))
                        .fallback_service(ServeDir::new(resource_dir))
                        .layer(cors)
                        .layer(DefaultBodyLimit::max(256 * 1024 * 1024))
                        .with_state(srv_state);
                    let _ = axum::serve(listener, router).await;
                });
            }

            app.manage(shared);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::Destroyed = event {
                    if let Some(stage) = window.app_handle().get_webview_window("easytuber-stage") {
                        let _ = stage.close();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_obs_port,
            open_stage_window,
            live_update,
            set_hotkeys
        ])
        .run(tauri::generate_context!())
        .expect("error while running EASY-TUBER Tauri application");
}
