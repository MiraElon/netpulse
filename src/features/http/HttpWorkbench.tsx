import { useCallback, useState } from "react";
import { Play } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { TargetInput } from "../../components/TargetInput";
import { addTargetHistory } from "../../lib/historyStore";
import { isTauriRuntime, probeHttp } from "../../lib/ipc";
import type { HttpProbeResult } from "../../types/probe";

function nowTimeStr(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface HttpWorkbenchProps {
  initialUrl?: string;
}

export function HttpWorkbench({ initialUrl }: HttpWorkbenchProps) {
  const [url, setUrl] = useState(initialUrl ?? "https://www.cloudflare.com");
  const [method, setMethod] = useState<"GET" | "HEAD">("GET");
  const [timeoutMs, setTimeoutMs] = useState(10000);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<HttpProbeResult | null>(null);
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

  const handleRun = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    addTargetHistory("http", trimmed);
    setHistoryVersion((v) => v + 1);
    setLoading(true);
    appendLog(
      "info",
      `发起 ${method} 拨测 → ${trimmed} (超时 ${timeoutMs}ms)${isTauriRuntime() ? "" : " [浏览器预览模拟]"}`
    );
    try {
      const res = await probeHttp({ url: trimmed, method, timeout_ms: timeoutMs });
      setResult(res);
      if (res.error) {
        appendLog("error", `请求失败: ${res.error}`);
      } else {
        appendLog(
          "success",
          `HTTP ${res.status_code} · IP ${res.target_ip ?? "—"} · Total ${res.timing.total_ms.toFixed(1)}ms (DNS ${res.timing.dns_ms.toFixed(1)} / TCP ${res.timing.tcp_ms.toFixed(1)} / TLS ${res.timing.tls_ms.toFixed(1)} / TTFB ${res.timing.ttfb_ms.toFixed(1)})`
        );
      }
    } catch (err) {
      appendLog("error", `执行异常: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  const timing = result?.timing;
  const total = timing ? Math.max(1, timing.total_ms) : 1;

  const stages = timing
    ? [
        { label: "DNS 解析", ms: timing.dns_ms, color: "bg-[#30B0C7]" },
        { label: "TCP 握手", ms: timing.tcp_ms, color: "bg-[#007AFF]" },
        { label: "TLS 握手", ms: timing.tls_ms, color: "bg-[#AF52DE]" },
        { label: "TTFB 首字节", ms: timing.ttfb_ms, color: "bg-[#34C759]" },
        { label: "内容下载", ms: timing.download_ms, color: "bg-[#FF9500]" },
      ]
    : [];

  let cumulativeOffset = 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {/* 参数栏 */}
      <div className="mac-card shrink-0 rounded-2xl p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              目标 URL（支持历史记录与回车拨测）
            </label>
            <TargetInput
              category="http"
              value={url}
              onChange={setUrl}
              onEnter={() => {
                if (!loading) void handleRun();
              }}
              disabled={loading}
              historyVersion={historyVersion}
              placeholder="https://example.com"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              方法
            </label>
            <div className="inline-flex rounded-xl bg-black/[0.06] p-0.5 dark:bg-white/[0.08]">
              {(["GET", "HEAD"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  className={`rounded-[10px] px-3 py-1 font-mono text-xs font-medium transition ${
                    method === m
                      ? "bg-white text-black shadow-xs dark:bg-white/[0.2] dark:text-white"
                      : "text-black/60 dark:text-white/60"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="w-24">
            <label className="mb-1 block text-[11px] font-medium text-black/55 dark:text-white/55">
              超时 (ms)
            </label>
            <input
              type="number"
              min={1000}
              max={30000}
              step={1000}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 font-mono text-sm text-black/90 focus:border-[#007AFF] focus:outline-none dark:border-white/[0.12] dark:bg-black/30 dark:text-white/95"
            />
          </div>

          <button
            onClick={() => void handleRun()}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-full bg-[#007AFF] px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-[#0066D6] disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {loading ? "请求中..." : "开始拨测"}
          </button>
        </div>
      </div>

      {/* 中间滚动区：概览卡片 + 瀑布图 + 响应头 */}
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-0.5">
      {/* 4 项概览卡片 */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          {
            label: "HTTP 状态码",
            value: result?.status_code ? String(result.status_code) : "—",
            good: Boolean(result?.status_code && result.status_code < 400),
          },
          {
            label: "总耗时 (Total)",
            value: timing ? `${timing.total_ms.toFixed(1)} ms` : "—",
          },
          { label: "目标 IP", value: result?.target_ip ?? "—" },
          { label: "响应大小", value: formatBytes(result?.content_length) },
        ].map((card) => (
          <div key={card.label} className="mac-card rounded-2xl px-4 py-3">
            <div className="text-[11px] text-black/45 dark:text-white/45">{card.label}</div>
            <div
              className={`mt-1 font-mono text-base font-semibold ${
                card.good
                  ? "text-[#248A3D] dark:text-[#30D158]"
                  : "text-black/90 dark:text-white/95"
              }`}
            >
              {card.value}
            </div>
          </div>
        ))}
      </div>

      {/* 分阶段耗时瀑布图 */}
      <div className="mac-card rounded-2xl p-4">
        <h3 className="mb-3 text-sm font-semibold text-black/85 dark:text-white/90">
          分阶段耗时瀑布图（单调时钟）
        </h3>
        {timing ? (
          <div className="space-y-3">
            {stages.map((st) => {
              const leftPct = (cumulativeOffset / total) * 100;
              const widthPct = Math.max(st.ms > 0 ? 1.8 : 0, (st.ms / total) * 100);
              cumulativeOffset += st.ms;
              return (
                <div key={st.label} className="grid grid-cols-[100px_1fr_72px] items-center gap-3 text-xs">
                  <span className="text-black/65 dark:text-white/70">{st.label}</span>
                  <div className="relative h-3.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                    <div
                      className={`absolute top-0 bottom-0 rounded-full transition-all duration-300 ${st.color}`}
                      style={{
                        left: `${Math.min(98, leftPct)}%`,
                        width: `${Math.min(100 - Math.min(98, leftPct), widthPct)}%`,
                      }}
                    />
                  </div>
                  <span className="text-right font-mono font-medium text-black/80 dark:text-white/85">
                    {st.ms.toFixed(1)} ms
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-black/45 dark:text-white/45">
            点击「开始拨测」查看 DNS / TCP / TLS / TTFB / Download 耗时拆解
          </div>
        )}
      </div>

      {/* 关键响应头 */}
      {result && result.headers.length > 0 && (
        <div className="mac-card rounded-2xl p-4">
          <h3 className="mb-2 text-sm font-semibold text-black/85 dark:text-white/90">关键响应头</h3>
          <div className="divide-y divide-black/[0.05] font-mono text-xs dark:divide-white/[0.06]">
            {result.headers.map(([k, v]) => (
              <div key={k} className="flex items-start justify-between gap-4 py-1.5">
                <span className="shrink-0 font-semibold text-[#007AFF] dark:text-[#0A84FF]">{k}</span>
                <span className="truncate text-black/75 dark:text-white/80">{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={loading ? "拨测中" : result ? (result.error ? "失败" : "完成") : "就绪"}
        running={loading}
        metaItems={[
          { label: "方法", value: method },
          { label: "状态码", value: result?.status_code ? String(result.status_code) : "—" },
          { label: "总耗时", value: timing ? `${timing.total_ms.toFixed(1)}ms` : "—" },
        ]}
        logs={logs}
        onClear={() => setLogs([])}
      />
    </div>
  );
}
