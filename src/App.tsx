import { useEffect, useMemo, useState } from "react";
import { Activity, ChevronLeft, Download, Moon, Search, Sun } from "lucide-react";
import { ExecutionConsole, type ExecutionLogItem } from "./components/ExecutionConsole";
import { DnsWorkbench } from "./features/dns/DnsWorkbench";
import { FavoritesPanel } from "./features/favorites/FavoritesPanel";
import { HomeDashboard, type ToolKey } from "./features/home/HomeDashboard";
import { HttpWorkbench } from "./features/http/HttpWorkbench";
import { MonitorWorkbench } from "./features/monitor/MonitorWorkbench";
import { MtrWorkbench } from "./features/mtr/MtrWorkbench";
import { NetInfoPanel } from "./features/netinfo/NetInfoPanel";
import { ProbeWorkbench } from "./features/probe/ProbeWorkbench";
import { CidrCalculator } from "./features/toolbox/CidrCalculator";
import {
  downloadTextFile,
  exportSessionsAsCsv,
  exportSessionsAsJson,
  exportSessionsAsMarkdown,
} from "./lib/export";
import { isTauriRuntime, listRecentSessions } from "./lib/ipc";
import type { FavoriteTarget, SessionSummary } from "./types/probe";

type ViewKey = "home" | ToolKey;

const VIEW_TITLES: Record<ViewKey, string> = {
  home: "NetPulse",
  netinfo: "本机网络详情",
  ping: "ICMP Ping",
  tcping: "TCPing",
  mtr: "MTR 路由追踪",
  dns: "DNS 多源对比",
  http: "HTTP / HTTPS 拨测",
  monitor: "多目标监控看板",
  favorites: "常用目标收藏夹",
  cidr: "IP / CIDR 子网计算器",
  history: "历史拨测记录",
};

interface LaunchParams {
  target: string;
  port: number | null;
  nonce: number;
}

export default function App() {
  const [view, setView] = useState<ViewKey>("home");
  const [dark, setDark] = useState(false);
  const [launchParams, setLaunchParams] = useState<LaunchParams | null>(null);

  // 历史记录页状态
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [historyLogs, setHistoryLogs] = useState<ExecutionLogItem[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [historyKind, setHistoryKind] = useState<"all" | "ping" | "tcping" | "mtr">("all");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const handleOpenTool = async (key: ToolKey) => {
    setLaunchParams(null);
    setView(key);
    if (key === "history") {
      const t0 = performance.now();
      const list = await listRecentSessions(50);
      setSessions(list);
      const elapsed = (performance.now() - t0).toFixed(0);
      setHistoryLogs([
        {
          id: `hist-${Date.now()}`,
          time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
          level: "success",
          message: `已从本地存储加载 ${list.length} 条会话记录 (${elapsed}ms)${isTauriRuntime() ? "" : " [浏览器预览示例]"}`,
        },
      ]);
    }
  };

  const handleLaunchFavorite = (fav: FavoriteTarget) => {
    setLaunchParams({ target: fav.target, port: fav.port, nonce: Date.now() });
    setView(fav.kind);
  };

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (historyKind !== "all" && s.kind !== historyKind) return false;
      if (historySearch.trim()) {
        const kw = historySearch.trim().toLowerCase();
        return s.target.toLowerCase().includes(kw);
      }
      return true;
    });
  }, [sessions, historyKind, historySearch]);

  const handleExport = (format: "md" | "csv" | "json") => {
    const ts = new Date().toISOString().slice(0, 10);
    if (format === "md") {
      downloadTextFile(
        `netpulse-history-${ts}.md`,
        exportSessionsAsMarkdown(filteredSessions),
        "text/markdown"
      );
    } else if (format === "csv") {
      downloadTextFile(
        `netpulse-history-${ts}.csv`,
        exportSessionsAsCsv(filteredSessions),
        "text/csv"
      );
    } else {
      downloadTextFile(
        `netpulse-history-${ts}.json`,
        exportSessionsAsJson(filteredSessions),
        "application/json"
      );
    }
    setHistoryLogs((prev) => [
      {
        id: `exp-${Date.now()}`,
        time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
        level: "info",
        message: `已导出 ${filteredSessions.length} 条记录为 ${format.toUpperCase()} 文件`,
      },
      ...prev.slice(0, 50),
    ]);
  };

  return (
    <div
      className={`flex h-screen flex-col overflow-hidden transition-colors duration-200 ${
        dark ? "bg-[#161618] text-[#F5F5F7]" : "bg-[#F5F5F7] text-[#1D1D1F]"
      }`}
    >
      {/* macOS 一体化毛玻璃顶栏 */}
      <header className="mac-toolbar z-30 flex h-13 shrink-0 items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3">
          {view === "home" ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-gradient-to-br from-[#007AFF] to-[#5856D6] text-white shadow-sm">
                <Activity className="h-4 w-4" />
              </div>
              <span className="text-[15px] font-semibold tracking-tight text-black/90 dark:text-white/95">
                NetPulse
              </span>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setView("home")}
                className="inline-flex items-center gap-0.5 rounded-full border border-black/[0.08] bg-white/80 py-1 pr-3 pl-2 text-xs font-medium text-black/80 shadow-xs hover:bg-white active:scale-[0.98] dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/90 dark:hover:bg-white/[0.14]"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                首页
              </button>
              <span className="text-sm font-semibold text-black/85 dark:text-white/90">
                {VIEW_TITLES[view]}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.06] bg-black/[0.04] px-2.5 py-1 text-[11px] font-medium text-black/60 dark:border-white/[0.08] dark:bg-white/[0.06] dark:text-white/65">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isTauriRuntime() ? "bg-[#34C759]" : "bg-[#FF9500]"
              }`}
            />
            {isTauriRuntime() ? "Tauri 引擎" : "浏览器预览"}
          </span>

          <button
            type="button"
            onClick={() => setDark((v) => !v)}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-black/[0.08] bg-white/80 text-black/70 hover:bg-white dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/80 dark:hover:bg-white/[0.14]"
            title={dark ? "切换到浅色外观" : "切换到深色外观"}
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* 主内容区域（全视口自适应，首页可滚，工具页内部分栏滚动 + 底部执行信息常驻） */}
      <main
        className={`mx-auto flex w-full max-w-[1600px] flex-1 min-h-0 flex-col px-4 py-4 sm:px-6 ${
          view === "home" ? "overflow-y-auto py-6" : "overflow-hidden"
        }`}
      >
        {view === "home" && <HomeDashboard onOpenTool={(k) => void handleOpenTool(k)} />}
        {view === "netinfo" && <NetInfoPanel />}
        {view === "ping" && (
          <ProbeWorkbench
            key={`ping-${launchParams?.nonce ?? 0}`}
            mode="ping"
            dark={dark}
            initialTarget={launchParams?.target}
          />
        )}
        {view === "tcping" && (
          <ProbeWorkbench
            key={`tcping-${launchParams?.nonce ?? 0}`}
            mode="tcping"
            dark={dark}
            initialTarget={launchParams?.target}
            initialPort={launchParams?.port}
          />
        )}
        {view === "mtr" && (
          <MtrWorkbench
            key={`mtr-${launchParams?.nonce ?? 0}`}
            initialTarget={launchParams?.target}
          />
        )}
        {view === "dns" && <DnsWorkbench />}
        {view === "http" && (
          <HttpWorkbench
            key={`http-${launchParams?.nonce ?? 0}`}
            initialUrl={launchParams?.target}
          />
        )}
        {view === "monitor" && <MonitorWorkbench />}
        {view === "favorites" && <FavoritesPanel onLaunch={handleLaunchFavorite} />}
        {view === "cidr" && <CidrCalculator />}

        {view === "history" && (
          <div className="flex h-full min-h-0 flex-col gap-3.5">
            <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold text-black/90 dark:text-white/95">
                  历史拨测记录
                </h2>
                <p className="text-xs text-black/50 dark:text-white/50">
                  SQLite WAL 异步批量落盘，默认保留最近 30 天记录，支持筛选与多格式报告导出
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                {(["md", "csv", "json"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={filteredSessions.length === 0}
                    onClick={() => handleExport(fmt)}
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.1] bg-white/80 px-3 py-1.5 text-xs font-medium text-black/75 hover:bg-white disabled:opacity-40 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/85"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {fmt === "md" ? "Markdown" : fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {/* 筛选栏 */}
            <div className="mac-card flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl p-3">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-black/40 dark:text-white/40" />
                <input
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="按目标 IP 或域名搜索..."
                  className="w-full rounded-xl border border-black/[0.08] bg-white py-1.5 pr-3 pl-8 text-xs focus:border-[#007AFF] focus:outline-none dark:border-white/[0.1] dark:bg-black/30 dark:text-white"
                />
              </div>

              <div className="inline-flex rounded-xl bg-black/[0.06] p-0.5 dark:bg-white/[0.08]">
                {(["all", "ping", "tcping", "mtr"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setHistoryKind(k)}
                    className={`rounded-[10px] px-3 py-1 text-xs font-medium uppercase transition ${
                      historyKind === k
                        ? "bg-white text-black shadow-xs dark:bg-white/[0.2] dark:text-white"
                        : "text-black/60 dark:text-white/60"
                    }`}
                  >
                    {k === "all" ? "全部" : k}
                  </button>
                ))}
              </div>
            </div>

            <div className="mac-card min-h-0 flex-1 overflow-auto rounded-2xl">
              {filteredSessions.length === 0 ? (
                <div className="py-16 text-center text-xs text-black/45 dark:text-white/45">
                  未找到符合条件的历史会话记录
                </div>
              ) : (
                <table className="w-full text-left font-mono text-xs">
                  <thead className="sticky top-0 z-10 border-b border-black/[0.06] bg-[#f8f8fa]/95 text-black/55 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#232327]/95 dark:text-white/55">
                    <tr>
                      <th className="py-2.5 pr-4 pl-4 font-sans font-medium">类型</th>
                      <th className="py-2.5 pr-4 font-sans font-medium">目标</th>
                      <th className="py-2.5 pr-4 font-sans font-medium">开始时间</th>
                      <th className="py-2.5 pr-4 font-sans font-medium">成功 / 总数</th>
                      <th className="py-2.5 pr-4 font-sans font-medium">平均延迟</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                    {filteredSessions.map((s) => (
                      <tr
                        key={s.session_id}
                        className="hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                      >
                        <td className="py-2.5 pr-4 pl-4 uppercase">
                          <span className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10.5px] font-medium text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                            {s.kind}
                          </span>
                        </td>
                        <td className="py-2.5 pr-4 text-black/85 dark:text-white/90">
                          {s.target}
                          {s.port ? `:${s.port}` : ""}
                        </td>
                        <td className="py-2.5 pr-4 text-black/55 dark:text-white/55">
                          {new Date(s.started_at_ms).toLocaleString("zh-CN")}
                        </td>
                        <td className="py-2.5 pr-4 text-black/75 dark:text-white/80">
                          {s.received} / {s.sent}
                        </td>
                        <td className="py-2.5 pr-4 font-semibold text-black/85 dark:text-white/90">
                          {s.avg_ms !== null ? `${s.avg_ms.toFixed(2)} ms` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <ExecutionConsole
              title="执行信息"
              statusText="查询完成"
              metaItems={[
                { label: "存储引擎", value: "SQLite WAL" },
                { label: "筛选结果", value: `${filteredSessions.length}/${sessions.length}` },
              ]}
              logs={historyLogs}
              onClear={() => setHistoryLogs([])}
            />
          </div>
        )}
      </main>
    </div>
  );
}
