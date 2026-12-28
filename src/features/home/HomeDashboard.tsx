import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Calculator,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  History,
  LayoutGrid,
  Network,
  Radio,
  RefreshCw,
  Route,
  Server,
  ShieldAlert,
  ShieldCheck,
  Star,
  Zap,
} from "lucide-react";
import { getLocalNetworkInfo, getPublicIpInfo } from "../../lib/ipc";
import type { LocalNetworkSnapshot, PublicIpInfo } from "../../types/probe";

export type ToolKey =
  | "netinfo"
  | "ping"
  | "tcping"
  | "mtr"
  | "dns"
  | "http"
  | "monitor"
  | "favorites"
  | "cidr"
  | "history";

interface HomeDashboardProps {
  onOpenTool: (key: ToolKey) => void;
}

function maskIp(val: string | null | undefined, masked: boolean): string {
  if (!val) return "—";
  if (!masked) return val;
  if (val.includes(".")) {
    const parts = val.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  return "***";
}

interface ToolCardItem {
  key: ToolKey;
  title: string;
  desc: string;
  category: "core" | "diag";
  iconBg: string;
  icon: typeof Activity;
  badge?: string;
}

const TOOL_CARDS: ToolCardItem[] = [
  {
    key: "ping",
    title: "ICMP Ping",
    desc: "免提权单调时钟测时，实时曲线与抖动丢包统计",
    category: "core",
    iconBg: "from-[#007AFF] to-[#0055D4]",
    icon: Activity,
  },
  {
    key: "tcping",
    title: "TCPing",
    desc: "纯 TCP 三次握手耗时，精准区分成功 / RST / 超时",
    category: "core",
    iconBg: "from-[#AF52DE] to-[#7D2AE8]",
    icon: Radio,
  },
  {
    key: "mtr",
    title: "MTR 路由追踪",
    desc: "逐跳延迟与丢包定位，免 Root ICMP 追踪与标准表导出",
    category: "core",
    iconBg: "from-[#30B0C7] to-[#0088A8]",
    icon: Route,
  },
  {
    key: "dns",
    title: "DNS 多源对比",
    desc: "并行查询阿里/腾讯/114/CF/Google DNS，秒查劫持与差异",
    category: "core",
    iconBg: "from-[#5856D6] to-[#3634A3]",
    icon: Server,
  },
  {
    key: "http",
    title: "HTTP / HTTPS 拨测",
    desc: "分阶段耗时瀑布图拆解 DNS / TCP / TLS / TTFB",
    category: "core",
    iconBg: "from-[#FF2D55] to-[#D7003A]",
    icon: Zap,
  },
  {
    key: "monitor",
    title: "多目标监控看板",
    desc: "并行探测网关 / DNS / 业务 / 海外节点，一眼定位故障层",
    category: "core",
    iconBg: "from-[#00C7BE] to-[#00897B]",
    icon: LayoutGrid,
  },
  {
    key: "favorites",
    title: "常用目标收藏夹",
    desc: "按分组管理常用排障目标，支持一键直达拨测",
    category: "diag",
    iconBg: "from-[#FFCC00] to-[#F59E0B]",
    icon: Star,
  },
  {
    key: "netinfo",
    title: "本机网络详情",
    desc: "活跃网卡、默认网关、DNS、系统代理与出口 IP",
    category: "diag",
    iconBg: "from-[#34C759] to-[#248A3D]",
    icon: Network,
  },
  {
    key: "cidr",
    title: "IP / CIDR 子网计算器",
    desc: "秒级计算网络地址、广播地址、掩码与可用主机数",
    category: "diag",
    iconBg: "from-[#FF9500] to-[#D97706]",
    icon: Calculator,
  },
  {
    key: "history",
    title: "历史拨测记录",
    desc: "SQLite WAL 异步归档会话查询与结果回溯",
    category: "diag",
    iconBg: "from-[#8E8E93] to-[#636366]",
    icon: History,
  },
];

export function HomeDashboard({ onOpenTool }: HomeDashboardProps) {
  const [localInfo, setLocalInfo] = useState<LocalNetworkSnapshot | null>(null);
  const [publicIp, setPublicIp] = useState<PublicIpInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [masked, setMasked] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [local, pub] = await Promise.all([
        getLocalNetworkInfo(),
        getPublicIpInfo(),
      ]);
      setLocalInfo(local);
      setPublicIp(pub);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const coreTools = TOOL_CARDS.filter((t) => t.category === "core");
  const diagTools = TOOL_CARDS.filter((t) => t.category === "diag");

  return (
    <div className="space-y-7">
      {/* 顶部标题 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-black/90 dark:text-white/95">
            网络诊断工具箱
          </h2>
          <p className="mt-1 text-sm text-black/50 dark:text-white/50">
            轻量、免提权、单调时钟高精度测时 — 点击任意工具立即开始排查
          </p>
        </div>
      </div>

      {/* 紧凑本机网络状态条 */}
      <section className="mac-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
            {/* 公网出口 */}
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/15 dark:text-[#0A84FF]">
                <Globe className="h-4.5 w-4.5" />
              </div>
              <div>
                <div className="text-[11px] text-black/45 dark:text-white/45">公网出口 IP</div>
                <div className="font-mono text-sm font-semibold text-black/90 dark:text-white/90">
                  {maskIp(publicIp?.ip, masked)}
                </div>
              </div>
            </div>

            <div className="hidden h-7 w-px bg-black/[0.08] sm:block dark:bg-white/[0.1]" />

            {/* 默认网关 */}
            <div>
              <div className="text-[11px] text-black/45 dark:text-white/45">默认网卡 / 网关</div>
              <div className="font-mono text-xs font-medium text-black/80 dark:text-white/85">
                {localInfo?.default_interface ?? "—"} · {localInfo?.default_gateway ?? "—"}
              </div>
            </div>

            {/* DNS */}
            <div>
              <div className="text-[11px] text-black/45 dark:text-white/45">DNS 服务器</div>
              <div className="font-mono text-xs font-medium text-black/80 dark:text-white/85">
                {localInfo?.dns_servers.length ? localInfo.dns_servers.join(", ") : "系统默认"}
              </div>
            </div>

            {/* 代理 */}
            <div>
              <div className="text-[11px] text-black/45 dark:text-white/45">系统代理</div>
              <div className="flex items-center gap-1 text-xs font-medium">
                {localInfo?.proxy.enabled ? (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5 text-[#FF9500]" />
                    <span className="text-[#C93400] dark:text-[#FF9F0A]">已开启</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5 text-[#34C759]" />
                    <span className="text-[#248A3D] dark:text-[#30D158]">直连</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMasked((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/[0.08] bg-white/70 text-black/60 hover:bg-white hover:text-black dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-white/65 dark:hover:bg-white/[0.1]"
              title={masked ? "显示完整 IP" : "隐私打码"}
            >
              {masked ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/[0.08] bg-white/70 text-black/60 hover:bg-white hover:text-black disabled:opacity-50 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-white/65 dark:hover:bg-white/[0.1]"
              title="刷新网络信息"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => onOpenTool("netinfo")}
              className="ml-1 inline-flex h-8 items-center gap-0.5 rounded-lg bg-[#007AFF]/10 px-2.5 text-xs font-medium text-[#007AFF] hover:bg-[#007AFF]/15 dark:bg-[#0A84FF]/15 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/25"
            >
              详情
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* 核心拨测工具 */}
      <section className="space-y-3">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-black/45 uppercase dark:text-white/45">
          核心拨测
        </h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {coreTools.map((tool) => (
            <ToolCard key={tool.key} item={tool} onClick={() => onOpenTool(tool.key)} />
          ))}
        </div>
      </section>

      {/* 网络诊断与效率工具 */}
      <section className="space-y-3">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-black/45 uppercase dark:text-white/45">
          诊断与效率工具
        </h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {diagTools.map((tool) => (
            <ToolCard key={tool.key} item={tool} onClick={() => onOpenTool(tool.key)} />
          ))}
        </div>
      </section>
    </div>
  );
}

function ToolCard({ item, onClick }: { item: ToolCardItem; onClick: () => void }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      className="mac-card group flex flex-col items-start rounded-2xl p-5 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-[#007AFF]/35 active:translate-y-0 dark:hover:border-[#0A84FF]/45"
    >
      <div className="mb-4 flex w-full items-start justify-between">
        <div
          className={`flex h-12 w-12 items-center justify-center rounded-[14px] bg-gradient-to-br ${item.iconBg} text-white shadow-sm ring-1 ring-black/5`}
        >
          <Icon className="h-6 w-6" />
        </div>
        {item.badge ? (
          <span className="rounded-full bg-black/[0.06] px-2.5 py-0.5 text-[10.5px] font-medium text-black/55 dark:bg-white/[0.1] dark:text-white/60">
            {item.badge}
          </span>
        ) : (
          <ChevronRight className="mt-1 h-4 w-4 text-black/25 transition-transform group-hover:translate-x-0.5 group-hover:text-[#007AFF] dark:text-white/25 dark:group-hover:text-[#0A84FF]" />
        )}
      </div>

      <div className="text-[15px] font-semibold text-black/90 dark:text-white/95">
        {item.title}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-black/55 dark:text-white/55">
        {item.desc}
      </p>
    </button>
  );
}
