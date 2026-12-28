import type {
  DnsCompareReport,
  DnsCompareRequest,
  FavoriteTarget,
  HttpProbeRequest,
  HttpProbeResult,
  LocalNetworkSnapshot,
  MonitorTarget,
  MonitorTargetResult,
  MtrConfig,
  MtrHopStat,
  MtrSnapshot,
  PingConfig,
  ProbeKind,
  ProbeSample,
  ProbeSnapshot,
  PublicIpInfo,
  SessionSummary,
  TcpingConfig,
} from "../types/probe";

export type UnlistenFn = () => void;

/** 判断当前是否运行在 Tauri 桌面宿主环境中 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// --- 浏览器预览模式下的轻量模拟调度器（仅非 Tauri 预览时生效） ---
const previewListeners = new Set<(snap: ProbeSnapshot) => void>();
const previewMtrListeners = new Set<(snap: MtrSnapshot) => void>();
const previewTimers = new Map<string, number>();

function startPreviewLoop(
  kind: ProbeKind,
  target: string,
  port: number | null,
  intervalMs: number,
  count: number | null
): string {
  const taskId = `preview-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const samples: ProbeSample[] = [];
  let seq = 0;
  let sent = 0;
  let received = 0;
  let lost = 0;
  let minMs: number | null = null;
  let maxMs: number | null = null;
  let mean = 0;
  let m2 = 0;

  const baseRtt = kind === "ping" ? 14.5 : 22.8;
  const resolvedIp = /^\d+\.\d+\.\d+\.\d+$/.test(target) ? target : "223.5.5.5";

  const emit = (running: boolean) => {
    const snap: ProbeSnapshot = {
      task_id: taskId,
      kind,
      target,
      resolved_ip: resolvedIp,
      port,
      running,
      stats: {
        sent,
        received,
        lost,
        last_ms: samples[samples.length - 1]?.rtt_ms ?? null,
        min_ms: minMs,
        max_ms: maxMs,
        avg_ms: received > 0 ? mean : null,
        stdev_ms: received > 1 ? Math.sqrt(Math.max(0, m2 / received)) : received === 1 ? 0 : null,
        loss_percent: sent > 0 ? (lost / sent) * 100 : 0,
      },
      recent_samples: [...samples],
      dropped_storage_samples: 0,
    };
    previewListeners.forEach((fn) => fn(snap));
  };

  const tick = () => {
    seq += 1;
    sent += 1;
    const isDrop = Math.random() < 0.06;
    if (isDrop) {
      lost += 1;
      samples.push({
        seq,
        timestamp_ms: Date.now(),
        status: "timeout",
        rtt_ms: null,
        ttl: null,
        target_ip: resolvedIp,
        error: "[预览模拟] Request Timeout",
      });
    } else {
      const rtt = Number((baseRtt + (Math.random() - 0.35) * 9.5).toFixed(2));
      received += 1;
      minMs = minMs === null ? rtt : Math.min(minMs, rtt);
      maxMs = maxMs === null ? rtt : Math.max(maxMs, rtt);
      const delta = rtt - mean;
      mean += delta / received;
      m2 += delta * (rtt - mean);
      samples.push({
        seq,
        timestamp_ms: Date.now(),
        status: "success",
        rtt_ms: rtt,
        ttl: kind === "ping" ? 56 : null,
        target_ip: resolvedIp,
        error: null,
      });
    }
    if (samples.length > 2000) samples.shift();

    const finished = count !== null && seq >= count;
    if (finished) {
      const timer = previewTimers.get(taskId);
      if (timer !== undefined) {
        window.clearInterval(timer);
        previewTimers.delete(taskId);
      }
      emit(false);
    } else {
      emit(true);
    }
  };

  window.setTimeout(tick, 80);
  const timer = window.setInterval(tick, Math.max(200, intervalMs));
  previewTimers.set(taskId, timer);
  return taskId;
}

function startPreviewMtr(config: MtrConfig): string {
  const taskId = `preview-mtr-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const resolvedIp = /^\d+\.\d+\.\d+\.\d+$/.test(config.target) ? config.target : "223.5.5.5";

  const topology = [
    { ip: "192.168.1.1", host: "router.local", asn: "LAN", loc: "本地局域网", base: 1.4, drop: 0 },
    { ip: "100.64.0.1", host: null, asn: "AS4134", loc: "上海电信接入", base: 4.8, drop: 0 },
    { ip: "61.152.24.1", host: null, asn: "AS4134", loc: "上海 城域网", base: 7.2, drop: 0.08 },
    { ip: "202.97.50.118", host: null, asn: "AS4134", loc: "ChinaNet 骨干", base: 10.6, drop: 0.12 },
    { ip: null, host: null, asn: null, loc: null, base: 0, drop: 1 },
    { ip: "202.97.33.17", host: null, asn: "AS4837", loc: "骨干互联节点", base: 13.4, drop: 0 },
    { ip: "115.239.211.9", host: "ae-2.hz.aliyun.net", asn: "AS37963", loc: "杭州 阿里云", base: 15.8, drop: 0 },
    { ip: resolvedIp, host: config.target, asn: "AS37963", loc: "目标终点", base: 16.9, drop: 0 },
  ];

  const hopAcc = topology.map(() => ({
    sent: 0,
    received: 0,
    lost: 0,
    min: null as number | null,
    max: null as number | null,
    mean: 0,
    m2: 0,
    last: null as number | null,
  }));

  let round = 0;

  const emit = (running: boolean) => {
    const hops: MtrHopStat[] = topology.map((t, idx) => {
      const a = hopAcc[idx];
      return {
        hop: idx + 1,
        ip: t.ip,
        hostname: t.host,
        asn: t.asn,
        location: t.loc,
        sent: a.sent,
        received: a.received,
        lost: a.lost,
        loss_percent: a.sent > 0 ? (a.lost / a.sent) * 100 : 0,
        last_ms: a.last,
        avg_ms: a.received > 0 ? a.mean : null,
        best_ms: a.min,
        worst_ms: a.max,
        stdev_ms: a.received > 1 ? Math.sqrt(Math.max(0, a.m2 / a.received)) : a.received === 1 ? 0 : null,
      };
    });
    const snap: MtrSnapshot = {
      task_id: taskId,
      target: config.target,
      resolved_ip: resolvedIp,
      running,
      round,
      reached_hop: topology.length,
      hops,
    };
    previewMtrListeners.forEach((fn) => fn(snap));
  };

  const tick = () => {
    round += 1;
    topology.forEach((t, idx) => {
      const a = hopAcc[idx];
      a.sent += 1;
      if (t.ip === null || Math.random() < t.drop) {
        a.lost += 1;
        a.last = null;
      } else {
        const rtt = Number(Math.max(0.4, t.base + (Math.random() - 0.35) * 4.2).toFixed(2));
        a.received += 1;
        a.last = rtt;
        a.min = a.min === null ? rtt : Math.min(a.min, rtt);
        a.max = a.max === null ? rtt : Math.max(a.max, rtt);
        const delta = rtt - a.mean;
        a.mean += delta / a.received;
        a.m2 += delta * (rtt - a.mean);
      }
    });

    const finished = config.count !== null && round >= config.count;
    if (finished) {
      const timer = previewTimers.get(taskId);
      if (timer !== undefined) {
        window.clearInterval(timer);
        previewTimers.delete(taskId);
      }
      emit(false);
    } else {
      emit(true);
    }
  };

  window.setTimeout(tick, 100);
  const timer = window.setInterval(tick, Math.max(400, config.interval_ms));
  previewTimers.set(taskId, timer);
  return taskId;
}

export async function getLocalNetworkInfo(): Promise<LocalNetworkSnapshot> {
  if (!isTauriRuntime()) {
    return {
      os: "macOS (浏览器预览)",
      default_interface: "en0",
      default_mac: "A4:83:E7:21:9B:0F",
      default_gateway: "192.168.1.1",
      dns_servers: ["223.5.5.5", "1.1.1.1"],
      proxy: {
        enabled: false,
        http_proxy: null,
        https_proxy: null,
        socks_proxy: null,
      },
      interfaces: [
        {
          name: "en0",
          ipv4: ["192.168.1.108"],
          ipv6: ["fe80::1c2b:3d4e:5f6a"],
          is_default: true,
        },
        {
          name: "utun3",
          ipv4: ["10.8.0.2"],
          ipv6: [],
          is_default: false,
        },
      ],
    };
  }
  return tauriInvoke<LocalNetworkSnapshot>("get_local_network_info");
}

export async function getPublicIpInfo(): Promise<PublicIpInfo | null> {
  if (!isTauriRuntime()) {
    return {
      ip: "203.0.113.42",
      org: "AS4134 Chinanet",
      city: "Shanghai",
      region: "Shanghai",
      country: "CN",
    };
  }
  return tauriInvoke<PublicIpInfo | null>("get_public_ip_info");
}

export async function startPing(config: PingConfig): Promise<string> {
  if (!isTauriRuntime()) {
    return startPreviewLoop("ping", config.target, null, config.interval_ms, config.count);
  }
  return tauriInvoke<string>("start_ping", { config });
}

export async function startTcping(config: TcpingConfig): Promise<string> {
  if (!isTauriRuntime()) {
    return startPreviewLoop("tcping", config.target, config.port, config.interval_ms, config.count);
  }
  return tauriInvoke<string>("start_tcping", { config });
}

export async function startMtr(config: MtrConfig): Promise<string> {
  if (!isTauriRuntime()) {
    return startPreviewMtr(config);
  }
  return tauriInvoke<string>("start_mtr", { config });
}

export async function queryDnsCompare(request: DnsCompareRequest): Promise<DnsCompareReport> {
  if (!isTauriRuntime()) {
    await new Promise((r) => setTimeout(r, 420));
    const recordsA =
      request.record_type === "AAAA"
        ? ["2408:8756:d0ff:11::1"]
        : request.record_type === "CNAME"
          ? [`${request.domain}.w.cdngslb.com`]
          : request.record_type === "MX"
            ? [`10 mx1.${request.domain}`, `20 mx2.${request.domain}`]
            : request.record_type === "TXT"
              ? ["v=spf1 include:_spf.example.com ~all"]
              : request.record_type === "NS"
                ? ["ns1.example.net", "ns2.example.net"]
                : ["110.242.68.3", "110.242.68.4"];

    const servers = request.servers.length
      ? request.servers
      : [
          { name: "阿里 DNS", ip: "223.5.5.5" },
          { name: "腾讯 DNS", ip: "119.29.29.29" },
          { name: "114 DNS", ip: "114.114.114.114" },
          { name: "Cloudflare", ip: "1.1.1.1" },
          { name: "Google DNS", ip: "8.8.8.8" },
        ];

    const results = servers
      .map((s, idx) => ({
        server_name: s.name,
        server_ip: s.ip,
        status: "success",
        rtt_ms: Number((12 + idx * 14 + Math.random() * 8).toFixed(2)),
        records:
          idx === 4 && request.record_type === "A"
            ? ["110.242.68.3", "110.242.68.4"]
            : recordsA,
        ttl: 120 + idx * 30,
        error: null,
      }))
      .sort((a, b) => (a.rtt_ms ?? 9999) - (b.rtt_ms ?? 9999));

    return {
      domain: request.domain,
      record_type: request.record_type,
      results,
      consistent: true,
    };
  }
  return tauriInvoke<DnsCompareReport>("query_dns_compare", { request });
}

export async function probeHttp(request: HttpProbeRequest): Promise<HttpProbeResult> {
  if (!isTauriRuntime()) {
    await new Promise((r) => setTimeout(r, 480));
    const dns_ms = Number((12 + Math.random() * 14).toFixed(2));
    const tcp_ms = Number((16 + Math.random() * 10).toFixed(2));
    const isHttps = !request.url.startsWith("http://");
    const tls_ms = isHttps ? Number((28 + Math.random() * 20).toFixed(2)) : 0;
    const ttfb_ms = Number((35 + Math.random() * 28).toFixed(2));
    const download_ms =
      request.method === "HEAD" ? 0 : Number((18 + Math.random() * 22).toFixed(2));
    const total_ms = Number((dns_ms + tcp_ms + tls_ms + ttfb_ms + download_ms).toFixed(2));
    return {
      url: request.url,
      final_url: request.url.startsWith("http") ? request.url : `https://${request.url}`,
      target_ip: "104.21.48.209",
      status_code: 200,
      content_length: request.method === "HEAD" ? 0 : 48231,
      timing: { dns_ms, tcp_ms, tls_ms, ttfb_ms, download_ms, total_ms },
      headers: [
        ["server", "cloudflare"],
        ["content-type", "text/html; charset=utf-8"],
        ["cache-control", "public, max-age=14400"],
        ["cf-ray", "8f3c2a1b4e9020f1-SIN"],
      ],
      error: null,
    };
  }
  return tauriInvoke<HttpProbeResult>("probe_http", { request });
}

export async function stopProbe(taskId: string): Promise<void> {
  if (!isTauriRuntime()) {
    const timer = previewTimers.get(taskId);
    if (timer !== undefined) {
      window.clearInterval(timer);
      previewTimers.delete(taskId);
    }
    return;
  }
  return tauriInvoke<void>("stop_probe", { taskId });
}

export async function listRecentSessions(limit = 50): Promise<SessionSummary[]> {
  if (!isTauriRuntime()) {
    return [
      {
        session_id: "preview-session-1",
        kind: "ping",
        target: "223.5.5.5",
        port: null,
        started_at_ms: Date.now() - 1800_000,
        ended_at_ms: Date.now() - 1740_000,
        sent: 60,
        received: 60,
        avg_ms: 14.32,
      },
      {
        session_id: "preview-session-2",
        kind: "tcping",
        target: "www.baidu.com",
        port: 443,
        started_at_ms: Date.now() - 3600_000,
        ended_at_ms: Date.now() - 3540_000,
        sent: 60,
        received: 59,
        avg_ms: 21.85,
      },
    ];
  }
  return tauriInvoke<SessionSummary[]>("list_recent_sessions", { limit });
}

export async function onProbeSnapshot(
  handler: (snapshot: ProbeSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewListeners.add(handler);
    return () => {
      previewListeners.delete(handler);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ProbeSnapshot>("probe-snapshot", (event) => {
    handler(event.payload);
  });
}

export async function onMtrSnapshot(
  handler: (snapshot: MtrSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewMtrListeners.add(handler);
    return () => {
      previewMtrListeners.delete(handler);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<MtrSnapshot>("mtr-snapshot", (event) => {
    handler(event.payload);
  });
}

// --- 多目标并行监控 ---
export async function probeMonitorBatch(targets: MonitorTarget[]): Promise<MonitorTargetResult[]> {
  if (!isTauriRuntime()) {
    await new Promise((r) => setTimeout(r, 180));
    return targets.map((t) => {
      const isLan = t.host.startsWith("192.168.") || t.host.startsWith("10.");
      const isGlobal = t.host === "1.1.1.1" || t.host === "8.8.8.8" || t.host.includes("cloudflare");
      const drop = Math.random() < (isGlobal ? 0.1 : 0.03);
      if (drop) {
        return {
          id: t.id,
          label: t.label,
          host: t.host,
          port: t.port,
          kind: t.kind,
          status: "timeout",
          rtt_ms: null,
          resolved_ip: t.host,
          error: "[预览模拟] Request Timeout",
          timestamp_ms: Date.now(),
        };
      }
      const base = isLan ? 1.6 : isGlobal ? 54 : 15;
      const jitter = isLan ? 1.2 : isGlobal ? 38 : 10;
      const rtt = Number((base + Math.random() * jitter).toFixed(2));
      return {
        id: t.id,
        label: t.label,
        host: t.host,
        port: t.port,
        kind: t.kind,
        status: "success",
        rtt_ms: rtt,
        resolved_ip: /^\d+\.\d+\.\d+\.\d+$/.test(t.host) ? t.host : "110.242.68.3",
        error: null,
        timestamp_ms: Date.now(),
      };
    });
  }
  return tauriInvoke<MonitorTargetResult[]>("probe_monitor_batch", { targets });
}

// --- 常用目标收藏夹 ---
const FAVORITES_STORAGE_KEY = "netpulse_favorites_v1";

const DEFAULT_FAVORITES: FavoriteTarget[] = [
  {
    id: "fav-gw",
    group_name: "本地网络",
    label: "默认网关",
    kind: "ping",
    target: "192.168.1.1",
    port: null,
    created_at_ms: 1700000001000,
  },
  {
    id: "fav-ali",
    group_name: "公共 DNS",
    label: "阿里 DNS",
    kind: "ping",
    target: "223.5.5.5",
    port: null,
    created_at_ms: 1700000002000,
  },
  {
    id: "fav-cf-mtr",
    group_name: "海外链路",
    label: "Cloudflare 路由",
    kind: "mtr",
    target: "1.1.1.1",
    port: null,
    created_at_ms: 1700000003000,
  },
  {
    id: "fav-baidu-https",
    group_name: "业务服务",
    label: "百度 HTTPS 端口",
    kind: "tcping",
    target: "www.baidu.com",
    port: 443,
    created_at_ms: 1700000004000,
  },
];

function readLocalFavorites(): FavoriteTarget[] {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(DEFAULT_FAVORITES));
      return DEFAULT_FAVORITES;
    }
    const parsed = JSON.parse(raw) as FavoriteTarget[];
    return Array.isArray(parsed) ? parsed : DEFAULT_FAVORITES;
  } catch {
    return DEFAULT_FAVORITES;
  }
}

function writeLocalFavorites(list: FavoriteTarget[]): void {
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // 忽略隐私模式下 localStorage 不可用
  }
}

export async function listFavorites(): Promise<FavoriteTarget[]> {
  if (!isTauriRuntime()) {
    return readLocalFavorites();
  }
  return tauriInvoke<FavoriteTarget[]>("list_favorites");
}

export async function saveFavorite(favorite: FavoriteTarget): Promise<void> {
  if (!isTauriRuntime()) {
    const list = readLocalFavorites().filter((f) => f.id !== favorite.id);
    writeLocalFavorites([favorite, ...list]);
    return;
  }
  return tauriInvoke<void>("save_favorite", { favorite });
}

export async function deleteFavorite(id: string): Promise<void> {
  if (!isTauriRuntime()) {
    const list = readLocalFavorites().filter((f) => f.id !== id);
    writeLocalFavorites(list);
    return;
  }
  return tauriInvoke<void>("delete_favorite", { id });
}
