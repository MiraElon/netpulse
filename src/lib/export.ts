import type { SessionSummary } from "../types/probe";

/** 触发浏览器下载纯文本文件 */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportSessionsAsMarkdown(sessions: SessionSummary[]): string {
  const lines = [
    "# NetPulse 历史拨测记录导出",
    "",
    `> 导出时间: ${new Date().toLocaleString("zh-CN")} · 共 ${sessions.length} 条记录`,
    "",
    "| 类型 | 目标 | 开始时间 | 成功/总数 | 丢包率 | 平均延迟 |",
    "| :--- | :--- | :--- | :---: | :---: | :---: |",
  ];
  for (const s of sessions) {
    const target = s.port ? `${s.target}:${s.port}` : s.target;
    const loss = s.sent > 0 ? (((s.sent - s.received) / s.sent) * 100).toFixed(1) + "%" : "—";
    const avg = s.avg_ms !== null ? `${s.avg_ms.toFixed(2)} ms` : "—";
    lines.push(
      `| ${s.kind.toUpperCase()} | \`${target}\` | ${new Date(s.started_at_ms).toLocaleString("zh-CN")} | ${s.received}/${s.sent} | ${loss} | ${avg} |`
    );
  }
  return lines.join("\n");
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const str = val === null || val === undefined ? "" : String(val);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportSessionsAsCsv(sessions: SessionSummary[]): string {
  const header = "session_id,kind,target,port,started_at,sent,received,loss_percent,avg_ms";
  const rows = sessions.map((s) => {
    const loss = s.sent > 0 ? (((s.sent - s.received) / s.sent) * 100).toFixed(2) : "";
    return [
      s.session_id,
      s.kind,
      s.target,
      s.port ?? "",
      new Date(s.started_at_ms).toISOString(),
      s.sent,
      s.received,
      loss,
      s.avg_ms !== null ? s.avg_ms.toFixed(2) : "",
    ]
      .map(escapeCsvCell)
      .join(",");
  });
  return [header, ...rows].join("\n");
}

export function exportSessionsAsJson(sessions: SessionSummary[]): string {
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      count: sessions.length,
      sessions,
    },
    null,
    2
  );
}
