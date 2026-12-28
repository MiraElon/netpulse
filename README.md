# NetPulse — macOS 轻量级专业网络拨测工作台

基于 **Tauri v2 + Rust (Tokio) + React + SQLite (WAL)** 构建的 macOS 网络拨测与诊断工具。完整需求与架构说明见 [docs/PRD-and-Architecture.md](docs/PRD-and-Architecture.md)。

## 核心特性
- **极致轻巧**：目标体积 8–15 MB（支持 Apple Silicon M1/M2/M3/M4 原生包及 Universal 通用包）。
- **免 Root 运行**：macOS 上通过非特权 `SOCK_DGRAM` + `IPPROTO_ICMP` Socket 实现 Ping / MTR；Windows 本地开发自动切换为原生 `IcmpSendEcho` API。
- **单调时钟高精度测时**：全链路延迟计算基于 `std::time::Instant`，免疫 NTP 校时导致的负延迟或毛刺。
- **24h+ 连续拨测防 OOM**：内存定长 `RingBuffer` + Welford O(1) 增量统计；有界通道背压保护 + 独立 OS 线程 SQLite WAL 批量落盘。

## macOS 一键安装（自动免弹窗）

脚本会自动完成：**下载 `.dmg` → 挂载镜像 → 安装到 `/Applications/NetPulse.app` → 自动执行 `xattr -cr` 清除隔离属性 → 启动应用**。

### 1. 公开仓库直接安装（推荐）
```bash
curl -fsSL https://raw.githubusercontent.com/MiraElon/netpulse/main/scripts/install-macos.sh | bash
```

### 2. 私有仓库安装（需设置 GitHub Token）
```bash
export GITHUB_TOKEN=你的_GitHub_Token
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://raw.githubusercontent.com/MiraElon/netpulse/main/scripts/install-macos.sh | bash
```

### 3. 安装本地或内网 `.dmg`
```bash
bash scripts/install-macos.sh /path/to/NetPulse.dmg
# 或自定义下载地址
bash scripts/install-macos.sh https://example.com/NetPulse.dmg
```

## 本地开发（Windows / macOS）

### 1. 环境准备
- Node.js 20+
- Rust 工具链（`rustup`）与平台构建工具（Windows 需安装 Visual Studio C++ Build Tools）

### 2. 启动前端预览（无需 Rust 即可预览界面）
```bash
npm install
npm run dev
```

### 3. 启动完整 Tauri 桌面客户端
```bash
npm run tauri dev
```

### 4. 运行核心引擎单元测试
```bash
cargo test -p netpulse-core
```

## macOS 发布与公证
- **免证书内部分发**：在 GitHub Actions 选择 **`Release macOS DMG (Apple Silicon M1 / Universal)`** → `Run workflow` → 选 `aarch64-apple-darwin` 并勾选 **`publish_release`**（或推送 `v*` Tag），自动产出 `.dmg` 并发布到 GitHub Releases。
- **正式签名公证**：在 GitHub 仓库 Secrets 中配置 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID` 后打 Tag 触发即可自动完成签名与苹果公证。
