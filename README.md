# NetPulse — macOS 轻量级专业网络拨测工作台

基于 **Tauri v2 + Rust (Tokio) + React + SQLite (WAL)** 构建的 macOS 网络拨测与诊断工具。完整需求与架构说明见 [docs/PRD-and-Architecture.md](docs/PRD-and-Architecture.md)。

## 核心特性
- **极致轻巧**：目标体积 8–15 MB（Universal Binary：`arm64` + `x86_64`），支持 DMG / Homebrew Cask 分发与 Apple Developer ID 签名公证。
- **免 Root 运行**：macOS 上通过非特权 `SOCK_DGRAM` + `IPPROTO_ICMP` Socket 实现 Ping / MTR；Windows 本地开发自动切换为原生 `IcmpSendEcho` API。
- **单调时钟高精度测时**：全链路延迟计算基于 `std::time::Instant`，免疫 NTP 校时导致的负延迟或毛刺。
- **24h+ 连续拨测防 OOM**：内存定长 `RingBuffer` + Welford O(1) 增量统计；有界通道背压保护 + SQLite WAL 异步批量落盘。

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
在 GitHub 仓库 Secrets 中配置 Apple Developer ID 证书与公证凭据（`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`）后，推送版本标签（如 `git tag v0.1.0 && git push origin v0.1.0`）即可自动触发 `.github/workflows/release-macos.yml` 构建、签名、公证并生成 `.dmg` 及 Homebrew Cask 所需的 SHA256。
