import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, Globe, Network, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { getLocalNetworkInfo, getPublicIpInfo } from "../../lib/ipc";
import type { LocalNetworkSnapshot, PublicIpInfo } from "../../types/probe";

function maskSensitive(val: string | null | undefined, masked: boolean): string {
  if (!val) return "—";
  if (!masked) return val;
  if (val.includes(".")) {
    const parts = val.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  if (val.includes(":")) {
    return val.slice(0, 6) + ":**:**";
  }
  return "***";
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export function NetInfoPanel() {
  const [localInfo, setLocalInfo] = useState<LocalNetworkSnapshot | null>(null);
  const [publicIp, setPublicIp] = useState<PublicIpInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);

  const appendLog = useCallback((level: ExecutionLogItem["level"], message: string) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        time: nowTimeStr(),
        level,
        message,
      },
      ...prev.slice(0, 80),
    ]);
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    const t0 = performance.now();
    try {
      const [local, pub] = await Promise.all([
        getLocalNetworkInfo(),
        getPublicIpInfo(),
      ]);
      setLocalInfo(local);
      setPublicIp(pub);
      const elapsed = (performance.now() - t0).toFixed(0);
      appendLog(
        "success",
        `已刷新本机网络信息 (${elapsed}ms): 检测到 ${local.interfaces.length} 个活跃接口，默认出口 ${local.default_interface ?? "—"}，代理 ${local.proxy.enabled ? "已开启" : "直连"}`
      );
      if (pub) {
        appendLog("info", `公网出口查询完成: ${pub.org ?? "未知运营商"} · ${pub.country ?? "—"}`);
      } else {
        appendLog("warn", "公网出口查询超时或当前处于离线环境");
      }
    } catch (err) {
      appendLog("error", `采集失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [appendLog]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-black/90 dark:text-white/95">本机网络详情</h2>
          <p className="text-xs text-black/50 dark:text-white/50">
            实时检测活跃网卡、默认网关、DNS、系统代理与公网出口
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPrivacyMode((v) => !v)}
            className="flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white/80 px-3.5 py-1.5 text-xs font-medium text-black/75 hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/85"
          >
            {privacyMode ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {privacyMode ? "取消打码" : "隐私打码"}
          </button>
          <button
            onClick={() => void refreshAll()}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0066D6] disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {/* 中间滚动区：概览卡片 + 接口列表 */}
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-0.5">
      {/* 顶部三卡片 */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="mac-card rounded-2xl p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-black/50 dark:text-white/50">
            <Globe className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
            公网出口 IP
          </div>
          <div className="font-mono text-base font-semibold text-black/90 dark:text-white/95">
            {maskSensitive(publicIp?.ip, privacyMode)}
          </div>
          <div className="mt-1 truncate text-xs text-black/50 dark:text-white/50">
            {publicIp
              ? [publicIp.org, publicIp.city, publicIp.country].filter(Boolean).join(" · ") || "未知归属"
              : "未获取到公网信息"}
          </div>
        </div>

        <div className="mac-card rounded-2xl p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-black/50 dark:text-white/50">
            <Network className="h-4 w-4 text-[#34C759]" />
            默认路由与 DNS
          </div>
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-black/45 dark:text-white/45">网卡 / 网关</span>
              <span className="font-mono text-black/85 dark:text-white/85">
                {localInfo?.default_interface ?? "—"} / {localInfo?.default_gateway ?? "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-black/45 dark:text-white/45">MAC 地址</span>
              <span className="font-mono text-black/85 dark:text-white/85">
                {maskSensitive(localInfo?.default_mac, privacyMode)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="shrink-0 text-black/45 dark:text-white/45">DNS</span>
              <span className="truncate font-mono text-black/85 dark:text-white/85">
                {localInfo?.dns_servers.length ? localInfo.dns_servers.join(", ") : "系统默认"}
              </span>
            </div>
          </div>
        </div>

        <div className="mac-card rounded-2xl p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-black/50 dark:text-white/50">
            {localInfo?.proxy.enabled ? (
              <ShieldAlert className="h-4 w-4 text-[#FF9500]" />
            ) : (
              <ShieldCheck className="h-4 w-4 text-[#34C759]" />
            )}
            系统代理状态
          </div>
          <div className="text-sm font-semibold">
            {localInfo?.proxy.enabled ? (
              <span className="text-[#C93400] dark:text-[#FF9F0A]">已开启系统/环境代理</span>
            ) : (
              <span className="text-[#248A3D] dark:text-[#30D158]">直连（未检测到代理）</span>
            )}
          </div>
          <div className="mt-1 space-y-0.5 font-mono text-xs text-black/50 dark:text-white/50">
            {localInfo?.proxy.http_proxy && <div>HTTP: {localInfo.proxy.http_proxy}</div>}
            {localInfo?.proxy.https_proxy && <div>HTTPS: {localInfo.proxy.https_proxy}</div>}
            {localInfo?.proxy.socks_proxy && <div>SOCKS: {localInfo.proxy.socks_proxy}</div>}
          </div>
        </div>
      </div>

      {/* 活跃网卡列表 */}
      <div className="mac-card rounded-2xl p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-black/85 dark:text-white/90">活跃网络接口</h3>
          <span className="font-mono text-xs text-black/45 dark:text-white/45">
            {localInfo?.os ?? "—"}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-black/[0.06] text-black/50 dark:border-white/[0.08] dark:text-white/50">
              <tr>
                <th className="py-2 pr-4 font-medium">接口名称</th>
                <th className="py-2 pr-4 font-medium">IPv4 地址</th>
                <th className="py-2 font-medium">IPv6 地址</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] font-mono dark:divide-white/[0.06]">
              {localInfo?.interfaces.map((iface) => (
                <tr key={iface.name} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
                  <td className="py-2.5 pr-4 text-black/85 dark:text-white/90">
                    {iface.name}
                    {iface.is_default && (
                      <span className="ml-2 rounded-full bg-[#007AFF]/12 px-2 py-0.5 font-sans text-[10px] font-medium text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                        默认出口
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-4 text-black/75 dark:text-white/80">
                    {iface.ipv4.length
                      ? iface.ipv4.map((ip) => maskSensitive(ip, privacyMode)).join(", ")
                      : "—"}
                  </td>
                  <td className="py-2.5 text-black/55 dark:text-white/55">
                    {iface.ipv6.length
                      ? iface.ipv6.map((ip) => maskSensitive(ip, privacyMode)).join(", ")
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={loading ? "采集中" : "已完成"}
        running={loading}
        metaItems={[
          { label: "接口数", value: String(localInfo?.interfaces.length ?? 0) },
          { label: "默认出口", value: localInfo?.default_interface ?? "—" },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
