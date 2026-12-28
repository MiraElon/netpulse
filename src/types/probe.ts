export type ProbeKind = "ping" | "tcping" | "mtr";

export type SampleStatus = "success" | "refused" | "timeout" | "error";

export interface ProbeSample {
  seq: number;
  timestamp_ms: number;
  status: SampleStatus;
  rtt_ms: number | null;
  ttl: number | null;
  target_ip: string | null;
  error: string | null;
}

export interface OnlineStats {
  sent: number;
  received: number;
  lost: number;
  last_ms: number | null;
  min_ms: number | null;
  max_ms: number | null;
  avg_ms: number | null;
  stdev_ms: number | null;
  loss_percent: number;
}

export interface ProbeSnapshot {
  task_id: string;
  kind: ProbeKind;
  target: string;
  resolved_ip: string | null;
  port: number | null;
  running: boolean;
  stats: OnlineStats;
  recent_samples: ProbeSample[];
  dropped_storage_samples: number;
}

export interface PingConfig {
  target: string;
  interval_ms: number;
  timeout_ms: number;
  payload_bytes: number;
  count: number | null;
}

export interface TcpingConfig {
  target: string;
  port: number;
  interval_ms: number;
  timeout_ms: number;
  count: number | null;
}

export interface NetworkInterfaceInfo {
  name: string;
  ipv4: string[];
  ipv6: string[];
  is_default: boolean;
}

export interface ProxyInfo {
  enabled: boolean;
  http_proxy: string | null;
  https_proxy: string | null;
  socks_proxy: string | null;
}

export interface PublicIpInfo {
  ip: string;
  org: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
}

export interface LocalNetworkSnapshot {
  os: string;
  default_interface: string | null;
  default_mac: string | null;
  default_gateway: string | null;
  dns_servers: string[];
  proxy: ProxyInfo;
  interfaces: NetworkInterfaceInfo[];
}

export interface SessionSummary {
  session_id: string;
  kind: ProbeKind;
  target: string;
  port: number | null;
  started_at_ms: number;
  ended_at_ms: number | null;
  sent: number;
  received: number;
  avg_ms: number | null;
}

// --- MTR ---
export interface MtrConfig {
  target: string;
  max_hops: number;
  interval_ms: number;
  timeout_ms: number;
  count: number | null;
}

export interface MtrHopStat {
  hop: number;
  ip: string | null;
  hostname: string | null;
  asn: string | null;
  location: string | null;
  sent: number;
  received: number;
  lost: number;
  loss_percent: number;
  last_ms: number | null;
  avg_ms: number | null;
  best_ms: number | null;
  worst_ms: number | null;
  stdev_ms: number | null;
}

export interface MtrSnapshot {
  task_id: string;
  target: string;
  resolved_ip: string;
  running: boolean;
  round: number;
  reached_hop: number | null;
  hops: MtrHopStat[];
}

// --- DNS 多源对比 ---
export interface DnsServerSpec {
  name: string;
  ip: string;
}

export interface DnsCompareRequest {
  domain: string;
  record_type: string;
  servers: DnsServerSpec[];
  timeout_ms?: number;
}

export interface DnsServerResult {
  server_name: string;
  server_ip: string;
  status: string;
  rtt_ms: number | null;
  records: string[];
  ttl: number | null;
  error: string | null;
}

export interface DnsCompareReport {
  domain: string;
  record_type: string;
  results: DnsServerResult[];
  consistent: boolean;
}

// --- HTTP / HTTPS 拨测 ---
export interface HttpProbeRequest {
  url: string;
  method: "GET" | "HEAD";
  timeout_ms?: number;
}

export interface HttpTimingBreakdown {
  dns_ms: number;
  tcp_ms: number;
  tls_ms: number;
  ttfb_ms: number;
  download_ms: number;
  total_ms: number;
}

export interface HttpProbeResult {
  url: string;
  final_url: string | null;
  target_ip: string | null;
  status_code: number | null;
  content_length: number | null;
  timing: HttpTimingBreakdown;
  headers: [string, string][];
  error: string | null;
}

// --- 多目标监控看板 ---
export interface MonitorTarget {
  id: string;
  label: string;
  kind: "ping" | "tcping";
  host: string;
  port: number | null;
  timeout_ms: number;
}

export interface MonitorTargetResult {
  id: string;
  label: string;
  host: string;
  port: number | null;
  kind: string;
  status: SampleStatus;
  rtt_ms: number | null;
  resolved_ip: string | null;
  error: string | null;
  timestamp_ms: number;
}

// --- 常用目标收藏夹 ---
export type FavoriteKind = "ping" | "tcping" | "mtr" | "http";

export interface FavoriteTarget {
  id: string;
  group_name: string;
  label: string;
  kind: FavoriteKind;
  target: string;
  port: number | null;
  created_at_ms: number;
}
