//! NetPulse Tauri v2 宿主层：负责状态管理、IPC Command 与节流事件推送

mod tray;

use netpulse_core::netinfo::{
    collect_local_network_info, fetch_public_ip_info, LocalNetworkSnapshot, PublicIpInfo,
};
use netpulse_core::probes::dns::{compare_dns, DnsCompareReport, DnsCompareRequest};
use netpulse_core::probes::http::{probe_http as run_http_probe, HttpProbeRequest, HttpProbeResult};
use netpulse_core::probes::monitor::{
    probe_monitor_batch as run_monitor_batch, MonitorTarget, MonitorTargetResult,
};
use netpulse_core::probes::mtr::{MtrConfig, MtrSnapshot};
use netpulse_core::probes::{PingConfig, ProbeSnapshot, TcpingConfig};
use netpulse_core::scheduler::TaskManager;
use netpulse_core::storage::{AsyncStorage, FavoriteTarget, SessionSummary};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tracing::warn;

const EVENT_PROBE_SNAPSHOT: &str = "probe-snapshot";
const EVENT_MTR_SNAPSHOT: &str = "mtr-snapshot";

struct AppState {
    manager: TaskManager,
}

#[tauri::command]
async fn get_local_network_info() -> Result<LocalNetworkSnapshot, String> {
    tokio::task::spawn_blocking(collect_local_network_info)
        .await
        .map_err(|e| format!("采集本机网络信息失败: {}", e))
}

#[tauri::command]
async fn get_public_ip_info() -> Option<PublicIpInfo> {
    fetch_public_ip_info().await
}

#[tauri::command]
async fn start_ping(
    app: AppHandle,
    state: State<'_, AppState>,
    config: PingConfig,
) -> Result<String, String> {
    let cb = Arc::new(move |snapshot: ProbeSnapshot| {
        let _ = app.emit(EVENT_PROBE_SNAPSHOT, snapshot);
    });
    state
        .manager
        .start_ping(config, cb)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_tcping(
    app: AppHandle,
    state: State<'_, AppState>,
    config: TcpingConfig,
) -> Result<String, String> {
    let cb = Arc::new(move |snapshot: ProbeSnapshot| {
        let _ = app.emit(EVENT_PROBE_SNAPSHOT, snapshot);
    });
    state
        .manager
        .start_tcping(config, cb)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_mtr(
    app: AppHandle,
    state: State<'_, AppState>,
    config: MtrConfig,
) -> Result<String, String> {
    let cb = Arc::new(move |snapshot: MtrSnapshot| {
        let _ = app.emit(EVENT_MTR_SNAPSHOT, snapshot);
    });
    state
        .manager
        .start_mtr(config, cb)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn query_dns_compare(request: DnsCompareRequest) -> DnsCompareReport {
    compare_dns(request).await
}

#[tauri::command]
async fn probe_http(request: HttpProbeRequest) -> HttpProbeResult {
    run_http_probe(request).await
}

#[tauri::command]
async fn probe_monitor_batch(targets: Vec<MonitorTarget>) -> Vec<MonitorTargetResult> {
    run_monitor_batch(targets).await
}

#[tauri::command]
async fn stop_probe(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state
        .manager
        .stop_task(&task_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_recent_sessions(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<SessionSummary>, String> {
    let storage = state.manager.storage().clone();
    let max_rows = limit.unwrap_or(50).clamp(1, 500);
    tokio::task::spawn_blocking(move || storage.list_recent_sessions(max_rows))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_favorites(state: State<'_, AppState>) -> Result<Vec<FavoriteTarget>, String> {
    let storage = state.manager.storage().clone();
    tokio::task::spawn_blocking(move || storage.list_favorites())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_favorite(state: State<'_, AppState>, favorite: FavoriteTarget) -> Result<(), String> {
    let storage = state.manager.storage().clone();
    tokio::task::spawn_blocking(move || storage.upsert_favorite(&favorite))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_favorite(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let storage = state.manager.storage().clone();
    tokio::task::spawn_blocking(move || storage.delete_favorite(&id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter("netpulse_core=info,netpulse_app=info")
        .init();

    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("netpulse"));
            let db_path = data_dir.join("netpulse.db");

            // 默认保留 30 天历史记录
            let storage = AsyncStorage::open(db_path, 30)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
            let manager = TaskManager::new(storage);

            app.manage(AppState { manager });

            if let Err(err) = tray::setup_tray(app.handle()) {
                warn!("初始化菜单栏托盘失败（不影响主窗口使用）: {}", err);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_local_network_info,
            get_public_ip_info,
            start_ping,
            start_tcping,
            start_mtr,
            query_dns_compare,
            probe_http,
            probe_monitor_batch,
            stop_probe,
            list_recent_sessions,
            list_favorites,
            save_favorite,
            delete_favorite,
        ])
        .run(tauri::generate_context!())
        .expect("启动 NetPulse 失败");
}
