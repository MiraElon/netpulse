import { useCallback, useState } from "react";
import { CheckCircle2, Play, TriangleAlert } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { TargetInput } from "../../components/TargetInput";
import { addTargetHistory } from "../../lib/historyStore";
import { isTauriRuntime, queryDnsCompare } from "../../lib/ipc";
import type { DnsCompareReport } from "../../types/probe";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS"] as const;

const DEFAULT_SERVERS = [
  { name: "阿里 DNS", ip: "223.5.5.5" },
  { name: "腾讯 DNS", ip: "119.29.29.29" },
  { name: "114 DNS", ip: "114.114.114.114" },
  { name: "Cloudflare", ip: "1.1.1.1" },
  { name: "Google DNS", ip: "8.8.8.8" },
];

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export function DnsWorkbench() {
  const [domain, setDomain] = useState("www.baidu.com");
  const [recordType, setRecordType] = useState<string>("A");
  const [customDns, setCustomDns] = useState("");
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<DnsCompareReport | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);

  const appendLog = useCallback((level: ExecutionLogItem["level"], message: string) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        time: nowTimeStr(),
        level,
        message,
      },
      ...prev.slice(0, 60),
    ]);
  }, []);

  const handleQuery = async () => {
    const trimmed = domain.trim();
    if (!trimmed) return;
    addTargetHistory("dns", trimmed);
    setHistoryVersion((v) => v + 1);
    setLoading(true);
    const t0 = performance.now();

    const servers = [...DEFAULT_SERVERS];
    if (customDns.trim()) {
      servers.push({ name: "自定义 DNS", ip: customDns.trim() });
    }

    appendLog(
      "info",
      `发起 ${recordType} 并行解析 → ${trimmed} (${servers.length} 台服务器)${isTauriRuntime() ? "" : " [浏览器预览模拟]"}`
    );

    try {
      const res = await queryDnsCompare({
        domain: trimmed,
        record_type: recordType,
        servers,
        timeout_ms: 3000,
      });
      setReport(res);
      const elapsed = (performance.now() - t0).toFixed(0);
      const okCount = res.results.filter((r) => r.status === "success").length;
      const fastest = res.results.find((r) => r.status === "success");
      appendLog(
        res.consistent ? "success" : "warn",
        `对比完成 (${elapsed}ms) · ${okCount}/${res.results.length} 成功 · ${res.consistent ? "所有返回结果一致" : "检测到不同解析结果"} · 最快: ${fastest ? `${fastest.server_name} (${fastest.rtt_ms?.toFixed(1)}ms)` : "—"}`
      );
    } catch (err) {
      appendLog("error", `查询失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {/* 控制卡片 */}
      <div className="mac-card shrink-0 space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              目标域名（支持历史记录与回车对比）
            </label>
            <TargetInput
              category="dns"
              value={domain}
              onChange={setDomain}
              onEnter={() => {
                if (!loading) void handleQuery();
              }}
              disabled={loading}
              historyVersion={historyVersion}
              placeholder="例如 www.baidu.com 或 github.com"
            />
          </div>

          <div className="w-44">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              附加自定义 DNS（可选）
            </label>
            <input
              value={customDns}
              onChange={(e) => setCustomDns(e.target.value)}
              placeholder="如 10.0.0.1"
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <button
            onClick={() => void handleQuery()}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#0066D6] disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {loading ? "查询中..." : "开始对比"}
          </button>
        </div>

        {/* Apple Segmented Control 记录类型切换 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl bg-black/[0.06] p-0.5 dark:bg-white/[0.08]">
            {RECORD_TYPES.map((rt) => (
              <button
                key={rt}
                type="button"
                onClick={() => setRecordType(rt)}
                className={`rounded-[10px] px-3 py-1 font-mono text-xs font-medium transition ${
                  recordType === rt
                    ? "bg-white text-black shadow-xs dark:bg-white/[0.2] dark:text-white"
                    : "text-black/60 hover:text-black dark:text-white/60 dark:hover:text-white"
                }`}
              >
                {rt}
              </button>
            ))}
          </div>

          {report && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                report.consistent
                  ? "bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]"
                  : "bg-[#FF9500]/15 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
              }`}
            >
              {report.consistent ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  解析结果一致
                </>
              ) : (
                <>
                  <TriangleAlert className="h-3.5 w-3.5" />
                  检测到解析差异
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* 结果对比表 */}
      <div className="mac-card min-h-0 flex-1 overflow-auto rounded-2xl">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-black/[0.06] bg-[#f8f8fa]/95 text-black/55 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#232327]/95 dark:text-white/55">
              <tr>
                <th className="py-2.5 pl-4 pr-3 font-medium">DNS 服务器</th>
                <th className="px-3 py-2.5 font-medium">IP</th>
                <th className="px-3 py-2.5 text-right font-medium">耗时</th>
                <th className="px-3 py-2.5 text-right font-medium">TTL</th>
                <th className="py-2.5 pl-3 pr-4 font-medium">解析记录 / 状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {report?.results.map((r, idx) => (
                <tr key={`${r.server_ip}-${idx}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
                  <td className="py-2.5 pl-4 pr-3 font-medium text-black/85 dark:text-white/90">
                    {r.server_name}
                    {idx === 0 && r.status === "success" && (
                      <span className="ml-2 rounded-full bg-[#34C759]/15 px-2 py-0.5 text-[10px] font-medium text-[#248A3D] dark:text-[#30D158]">
                        最快
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-black/55 dark:text-white/55">
                    {r.server_ip}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                    {r.rtt_ms !== null ? `${r.rtt_ms.toFixed(1)} ms` : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-black/55 dark:text-white/55">
                    {r.ttl ?? "—"}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 font-mono">
                    {r.status === "success" ? (
                      <span className="text-black/80 dark:text-white/85">
                        {r.records.length > 0 ? r.records.join(", ") : "(空记录)"}
                      </span>
                    ) : (
                      <span className="text-[#D70015] dark:text-[#FF453A]">{r.error ?? r.status}</span>
                    )}
                  </td>
                </tr>
              ))}
              {!report && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-black/45 dark:text-white/45">
                    点击「开始对比」并行测试多台公共 DNS 解析耗时与结果一致性
                  </td>
                </tr>
              )}
            </tbody>
          </table>
      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={loading ? "查询中" : report ? "对比完成" : "就绪"}
        running={loading}
        metaItems={[
          { label: "协议", value: "RFC 1035 UDP" },
          { label: "记录类型", value: recordType },
          { label: "一致性", value: report ? (report.consistent ? "一致" : "有差异") : "—" },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
