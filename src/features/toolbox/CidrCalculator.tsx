import { useMemo, useState } from "react";
import { ExecutionConsole, type ExecutionLogItem } from "../../components/ExecutionConsole";
import { TargetInput } from "../../components/TargetInput";
import { addTargetHistory } from "../../lib/historyStore";

interface CidrResult {
  network: string;
  broadcast: string;
  mask: string;
  wildcard: string;
  firstHost: string;
  lastHost: string;
  totalHosts: number;
  usableHosts: number;
}

function ipToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    num = ((num << 8) | v) >>> 0;
  }
  return num;
}

function intToIp(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join(".");
}

function calcCidr(input: string): CidrResult | null {
  const [ipPart, prefixPart] = input.trim().split("/");
  if (!ipPart || !prefixPart) return null;
  const ipInt = ipToInt(ipPart);
  const prefix = Number(prefixPart);
  if (ipInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return null;
  }

  const maskInt = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const wildcardInt = (~maskInt) >>> 0;
  const networkInt = (ipInt & maskInt) >>> 0;
  const broadcastInt = (networkInt | wildcardInt) >>> 0;
  const totalHosts = Math.pow(2, 32 - prefix);
  const usableHosts = prefix >= 31 ? totalHosts : Math.max(0, totalHosts - 2);
  const firstHost = prefix >= 31 ? intToIp(networkInt) : intToIp((networkInt + 1) >>> 0);
  const lastHost = prefix >= 31 ? intToIp(broadcastInt) : intToIp((broadcastInt - 1) >>> 0);

  return {
    network: intToIp(networkInt),
    broadcast: intToIp(broadcastInt),
    mask: intToIp(maskInt),
    wildcard: intToIp(wildcardInt),
    firstHost,
    lastHost,
    totalHosts,
    usableHosts,
  };
}

export function CidrCalculator() {
  const [cidr, setCidr] = useState("192.168.1.10/24");
  const [historyVersion, setHistoryVersion] = useState(0);
  const result = useMemo(() => calcCidr(cidr), [cidr]);

  const execLogs: ExecutionLogItem[] = useMemo(() => {
    const now = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    if (result) {
      return [
        {
          id: "cidr-ok",
          time: now,
          level: "success",
          message: `解析成功: ${cidr.trim()} → 网段 ${result.network} / 掩码 ${result.mask} / 可用主机 ${result.usableHosts}`,
        },
        {
          id: "cidr-range",
          time: now,
          level: "info",
          message: `可用地址范围: ${result.firstHost} ~ ${result.lastHost} (广播地址 ${result.broadcast})`,
        },
      ];
    }
    return [
      {
        id: "cidr-err",
        time: now,
        level: "error",
        message: `格式校验未通过: "${cidr}" 不是合法的 IPv4 CIDR（示例：192.168.1.0/24）`,
      },
    ];
  }, [cidr, result]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="shrink-0">
        <h2 className="text-xl font-semibold text-black/90 dark:text-white/95">IP / CIDR 子网计算器</h2>
        <p className="text-xs text-black/50 dark:text-white/50">
          输入 IPv4 CIDR（如 10.0.12.5/22），实时计算网段、掩码与可用地址范围（按回车保存到历史）
        </p>
      </div>

      <div className="mac-card min-h-0 flex-1 overflow-y-auto rounded-2xl p-5">
        <label className="mb-1.5 block text-[11px] font-medium text-black/55 dark:text-white/55">
          IPv4 / 前缀长度
        </label>
        <div className="max-w-md">
          <TargetInput
            category="cidr"
            value={cidr}
            onChange={setCidr}
            onEnter={() => {
              if (result) {
                addTargetHistory("cidr", cidr.trim());
                setHistoryVersion((v) => v + 1);
              }
            }}
            historyVersion={historyVersion}
            placeholder="例如 192.168.1.10/24"
          />
        </div>

        {result ? (
          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
            {[
              { label: "网络地址 (Network)", value: result.network },
              { label: "广播地址 (Broadcast)", value: result.broadcast },
              { label: "子网掩码 (Netmask)", value: result.mask },
              { label: "通配符掩码 (Wildcard)", value: result.wildcard },
              { label: "可用主机范围", value: `${result.firstHost} ~ ${result.lastHost}` },
              { label: "地址总数 / 可用主机数", value: `${result.totalHosts} / ${result.usableHosts}` },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-black/[0.06] bg-black/[0.025] px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.04]"
              >
                <div className="text-[11px] text-black/50 dark:text-white/50">{item.label}</div>
                <div className="mt-1 font-mono text-sm font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 text-xs text-[#D70015] dark:text-[#FF453A]">
            请输入合法的 IPv4 CIDR 格式（例如 192.168.1.0/24）
          </div>
        )}
      </div>

      {/* 底部执行信息 */}
      <ExecutionConsole
        title="执行信息"
        statusText={result ? "校验通过" : "格式错误"}
        metaItems={[
          { label: "算法", value: "IPv4 Bitwise" },
          { label: "可用主机", value: result ? String(result.usableHosts) : "—" },
        ]}
        logs={execLogs}
      />
    </div>
  );
}
