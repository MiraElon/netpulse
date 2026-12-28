# macOS 轻量专业网络拨测工具 —— 需求与架构设计文档（PRD & Architecture）

> **项目暂定代号**：`NetPulse`（待最终确认）  
> **文档状态**：方案已确认，待启动 M1 工程脚手架  
> **适用平台**：macOS（Universal Binary：`arm64` + `x86_64`），支持 Windows 本地研发调试

---

## 1. 项目概述与设计原则

### 1.1 产品定位
打造一款面向开发者、运维工程师、网络排障人员的 **macOS 轻量级专业网络拨测与诊断工作台**：开箱即用、免提权运行、低资源占用、结果可导出，适合日常快速排障与 24 小时以上连续稳定性拨测。

### 1.2 核心设计原则
| 原则 | 目标与约束 |
| :--- | :--- |
| **极致轻巧** | 安装包体积目标 **8–15 MB**（`universal-apple-darwin` 通用二进制），拒绝 Electron 冗余体积 |
| **免 Root 优先** | 在 macOS 上基于非特权 ICMP Socket 实现 Ping 与 MTR，无需频繁弹密码框提权 |
| **微秒级高精度** | 全链路 RTT 计算严格使用**单调时钟（Monotonic Clock）**，免疫系统 NTP 校时跳变 |
| **24h+ 长稳运行** | 内存使用**定长环形缓冲区（Ring Buffer）**，历史明细异步批量落盘 SQLite，长时间运行内存恒定、零 FD 泄漏 |
| **跨平台研发闭环** | 核心引擎抽象平台层（PAL），支持在 **Windows 本地完整开发与调试**，通过 **macOS CI 自动构建、签名与公证** |

---

## 2. 技术栈与分发方案（已锁定）

### 2.1 技术选型
- **桌面框架**：`Tauri v2`
  - 复用 macOS 原生 `WKWebView`（无内置 Chromium 体积开销）。
  - 原生支持菜单栏常驻（`TrayIcon`）、全局快捷键、深色/浅色模式自适应。
- **核心后端引擎**：`Rust` + `Tokio` 异步运行时
  - 无 GC 停顿，异步 I/O 与高精度计时稳定性极佳。
  - 拨测引擎独立封装为纯 Rust Crate（`crates/netpulse-core`），与 UI 解耦，未来可直接复用构建 CLI 工具。
- **前端界面**：`React` + `TypeScript` + `Vite` + `Tailwind CSS`
  - 实时折线图选用超轻量高性能 Canvas 方案（如 `uPlot` 或自研 Canvas 曲线，打包体积 `< 500 KB`），保证高频刷新与 24h 窗口下 60fps 丝滑渲染。
- **本地存储**：`SQLite`（`rusqlite` / `sqlx`，强制启用 `WAL` 模式）
  - 离线 IP 归属/ASN 查询采用本地轻量化 `MMDB`（MaxMind DB 格式）库。

### 2.2 分发、签名与公证
- **分发渠道**：
  1. `.dmg` 安装包（GitHub Releases 直接下载）
  2. `Homebrew Cask`（提供自定义 Tap，支持 `brew install --cask <name>` 一键安装升级）
- **为什么不强走 Mac App Store**：MAS 强制开启 `App Sandbox`，会限制部分底层网络探测能力与系统网络诊断接口。
- **签名与公证流水线**：
  - 通过 GitHub Actions `macos-latest` runner 编译 `aarch64-apple-darwin` 与 `x86_64-apple-darwin`，合并为 **Universal Binary**。
  - 使用 **Apple Developer ID Application** 证书执行 Hardened Runtime 签名（`codesign --options runtime`）。
  - 封装 `.dmg` 后调用 `xcrun notarytool submit --wait` 提交苹果公证，并通过 `xcrun stapler staple` 完成票据装订，确保用户双击无 Gatekeeper 拦截警告。

---

## 3. 功能需求清单（PRD）

### 3.1 常驻面板：本机网络信息（Local Network Info）
打开应用即可一目了然看到当前机器的网络拓扑与出口环境，辅助快速排除本地问题：
- **活跃网络接口**（Wi-Fi / 有线以太网 / VPN `utun` 虚拟网卡等）：
  - 接口名、连接状态、IPv4 地址、IPv6 地址、子网掩码、MAC 地址、MTU。
- **路由与代理状态**：
  - 默认网关 IP、系统生效 DNS 服务器列表。
  - 系统代理检测（HTTP / HTTPS / SOCKS5 代理地址及 PAC 自动配置脚本状态）。
- **公网出口信息**：
  - 公网 IPv4 / IPv6 地址、ASN、运营商与地理位置（支持手动一键刷新）。
  - 提供**“隐私打码模式”**，一键对公网 IP、MAC 地址与 SSID 脱敏，方便截图发工单或群聊。
- **macOS Wi-Fi 扩展信息**：
  - SSID、信道、RSSI 信号强度、噪声值、协商速率（在未授予位置权限时自动隐藏敏感字段并优雅降级）。

### 3.2 核心拨测模块（P0 - MVP）

#### 1. Ping（ICMPv4 / ICMPv6）
- **参数配置**：目标域名/IP、发包间隔（`100ms`–`10s`）、Payload 字节数、超时时间、发包次数或持续模式、IP 协议栈偏好（自动 / 仅 IPv4 / 仅 IPv6）。
- **实时指标**：`Sent` / `Recv` / `Loss%` / `Last` / `Min` / `Avg` / `Max` / `Jitter (StDev)` / `TTL`。
- **可视化**：实时延迟滚动折线图（丢包以醒目红点/断线标记）+ 可检索/可暂停滚动的样本明细列表。

#### 2. TCPing（端口连通性与握手耗时）
- **参数配置**：目标 Host、支持单端口及**多端口并发**（如 `80,443,22`）、发包间隔、超时时间、持续模式。
- **状态精细区分**：
  - `Connected`（成功完成三次握手，收到 `SYN-ACK`）
  - `Refused`（端口未监听，收到 `RST`）
  - `Timeout`（被防火墙丢弃或链路中断）
- **精确测时**：DNS 解析独立展示与缓存，**TCPing RTT 严格仅计算纯 TCP 握手耗时**。

#### 3. MTR（实时路由追踪与链路质量诊断）
- **探测模式**：免 Root ICMP / UDP 模式，可配置最大跳数（默认 30）、每跳发包间隔与超时。
- **逐跳统计列**：`Hop`、`Host/IP`、异步 `PTR` 反向域名、离线 `ASN / 地理位置`、`Loss%`、`Snt`、`Last`、`Avg`、`Best`、`Wrst`、`StDev`。
- **诊断交互**：
  - 支持暂停/继续、一键重置统计（不中断当前任务配置）。
  - 一键复制**标准 MTR 纯文本对齐表格**，直接粘贴给运营商或云厂商工单。
  - 异常跳高亮（如丢包持续传导至终点 vs 仅中间节点 ICMP 限速提示）。

#### 4. 会话管理与报告导出
- **历史记录**：拨测会话元数据与采样明细自动持久化到 SQLite，支持按工具类型、目标、时间筛选与**历史曲线回放**。
- **收藏夹**：支持按分组管理常用目标（如“默认网关”“生产机房”“海外节点”），一键发起拨测。
- **多格式导出**：支持一键导出为 **Markdown / 纯文本 / CSV / JSON** 排障报告（可选附带本机网络信息快照）。

### 3.3 常用网络诊断工具（P1 - 增强工作台）

#### 5. DNS 拨测与多源对比
- 支持记录类型：`A` / `AAAA` / `CNAME` / `MX` / `TXT` / `NS` / `SOA` / `SRV`。
- 支持协议：`UDP` / `TCP` / `DoH`（DNS over HTTPS）。
- **多 DNS 并行对比**：内置常用公共 DNS（阿里 `223.5.5.5`、腾讯 `119.29.29.29`、114 `114.114.114.114`、Google `8.8.8.8`、Cloudflare `1.1.1.1`）及自定义 DNS，横向对比解析耗时、TTL 与返回 IP 一致性，快速排查 DNS 劫持或污染。

#### 6. HTTP / HTTPS 拨测
- **分阶段耗时瀑布图**：精准拆解 `DNS` -> `TCP` -> `TLS` -> `TTFB` -> `Total` 各阶段耗时。
- 展示 HTTP 状态码、重定向链、关键响应头、TLS 协议版本、证书颁发者/域名及**过期剩余天数告警**。

#### 7. 多目标监控看板（Monitor Dashboard）
- 支持同时对 5–20 个关键节点（如：`局域网网关` + `公共 DNS` + `业务域名/IP`）进行低频持续拨测。
- 卡片 + 列表双视图，一眼判断故障发生层（本地 Wi-Fi/路由器问题 vs 宽带运营商出口问题 vs 目标服务器故障）。

#### 8. 快捷工具箱（Toolbox）
- **轻量常用端口检测**：针对单主机常用端口集合做连通性速检（严格限制并发速率与超时，定位为排障工具而非扫描器）。
- **IP / CIDR 子网计算器**：输入 IP/掩码或 CIDR，实时计算网络地址、广播地址、子网掩码、通配符掩码、可用 IP 范围与主机数量。
- **IP 归属 / ASN / Whois 快查**：结合离线 MMDB 与在线 RDAP/Whois 查询。

#### 9. macOS 菜单栏（Menu Bar）迷你监控
- 可选常驻 macOS 顶部状态栏，实时显示指定核心节点的最新 RTT 与丢包告警图标，不占 Dock 空间，点击弹窗快速预览。

---

## 4. 核心架构与长稳性设计

### 4.1 分层架构图

```mermaid
flowchart TD
    UI["展示层 UI (React + TypeScript + Canvas 图表)<br/>本机网络面板 / 拨测视图 / 监控看板 / 工具箱 / 菜单栏弹窗"]
    IPC["通信层 (Tauri v2 IPC)<br/>Command 调用 + 节流 Event Stream (200–500ms 批推)"]

    subgraph CORE["核心引擎层 (crates/netpulse-core)"]
        SCHED["任务调度与生命周期管理<br/>TaskManager / CancellationToken / 双级 Semaphore 限流"]
        MEM["内存有界缓存与统计<br/>定长 RingBuffer + Welford O(1) 增量统计器"]
        EMIT["推送节流器<br/>Throttled Emitter"]

        subgraph PROBES["跨平台协议探针 (PAL)"]
            P1["ICMP Ping<br/>macOS: DGRAM ICMP / Win: IcmpSendEcho2"]
            P2["TCPing<br/>非阻塞 Connect + 单调时钟"]
            P3["MTR 引擎<br/>TTL 递增并发探测 + 异步 PTR/GeoIP 池"]
            P4["DNS / HTTP 探针<br/>(P1 扩展)"]
        end
    end

    subgraph STORE["数据与离线库层"]
        DB["SQLite (WAL 模式)<br/>有界 mpsc 通道 + 后台异步批量 Writer + 自动清理"]
        MMDB["离线 GeoIP / ASN (MMDB)<br/>+ LRU 缓存"]
    end

    UI <--> IPC
    IPC <--> SCHED
    EMIT --> IPC
    SCHED --> P1 & P2 & P3 & P4
    P1 & P2 & P3 & P4 --> MEM
    MEM --> EMIT
    MEM -->|"try_send (有界背压)"| DB
    P3 -.->|"异步非阻塞查询"| MMDB
```

### 4.2 单调时钟计时规范（Monotonic Clock）
- **RTT 计算**：全链路耗时**强制且仅允许**使用 Rust `std::time::Instant`：
  - macOS 底层具备单调不回退语义（避免系统 NTP 自动校时、夏令时切换或手动改时间导致的负延迟或毛刺）。
  - Windows 底层使用高精度 `QueryPerformanceCounter`。
- **时间戳展示**：`SystemTime` / UTC Unix Epoch 仅用于记录样本的发生时间以便前端 X 轴展示与 SQLite 归档，**绝不参与任何耗时差值计算**。

### 4.3 24 小时+ 连续拨测防 OOM 架构
1. **内存恒定（定长环形缓冲区 Ring Buffer）**
   - 每个拨测任务仅在内存中保留定长样本窗口（如默认 `2000–5000` 个点，可配置），旧样本自动覆写，杜绝 `Vec` 无限膨胀。
   - 前端图表同样维持定长滑动窗口，确保长时间打开界面 WebView 内存稳定。
2. **O(1) 增量统计（Welford 算法）**
   - `Min`、`Max`、`Avg` 与 `StDev / Jitter` 使用 Welford 在线算法增量更新，每来一个样本仅做常数次浮点运算，不遍历历史数组。
3. **异步批量落盘（SQLite WAL）**
   - 独立后台 Writer Task 通过有界 `tokio::sync::mpsc::channel(4096)` 接收样本。
   - 按**时间窗（如每 1 秒）或批量阈值（如每 100 条）**开启单个事务批量写入 SQLite，启用 `PRAGMA journal_mode = WAL;` 与 `PRAGMA synchronous = NORMAL;`。
   - **背压保护**：若磁盘极端卡顿导致通道满，使用 `try_send` 丢弃明细写入并累加丢弃计数，**保留完整聚合统计且绝不阻塞探测主循环**。
4. **自动清理与体积上限**
   - 支持配置历史保留天数（默认 30 天）与数据库最大体积阈值（如 500 MB）。
   - 应用启动时及每日低峰执行过期记录清理与 `PRAGMA incremental_vacuum;`。

### 4.4 并发限流、隔离与 Socket 句柄回收
- **双级并发控制**：全局与单任务两级 `tokio::sync::Semaphore` 严格限制最大同时打开的 Socket 数量，避免触发 macOS 默认文件描述符上限（`ulimit -n`）。
- **毫秒级优雅取消与 FD 回收**：每个任务绑定独立 `tokio_util::sync::CancellationToken`；任务停止或窗口关闭时触发取消，依赖 Rust RAII 机制在 Drop 时自动关闭 Socket 并回收 FD。
- **慢查询隔离**：MTR 中的 PTR 反向域名解析与 GeoIP/ASN 查询放入独立的有界工作池并配备 LRU 缓存，**与发包/收包主循环物理隔离**，防止 DNS 超时拖慢路由探测。
- **IPC 推送节流**：引擎层按 `200ms–500ms` 窗口聚合最新状态后批量推送至 UI，避免高频拨测或 30 跳并发 MTR 刷爆 WebView 主线程。

---

## 5. 跨平台研发与 macOS 适配方案

为满足“**主力在 Windows 开发 + 最终高质量发布 macOS 版本**”的工作流，设计如下平台抽象层（PAL）与 CI/CD 流水线：

### 5.1 平台抽象层（PAL）
`crates/netpulse-core` 定义统一的 Trait 接口（`IcmpProber`、`RouteProber`、`SystemNetInspector`），按目标系统条件编译：

| 能力 | macOS 实现 (`#[cfg(target_os = "macos")]`) | Windows 开发实现 (`#[cfg(target_os = "windows")]`) |
| :--- | :--- | :--- |
| **ICMP Ping** | `socket2` 非特权 `SOCK_DGRAM` + `IPPROTO_ICMP` / `IPPROTO_ICMPV6`（免 Root） | Windows 原生 ICMP API（`IcmpSendEcho2` / `Icmp6SendEcho2`） |
| **MTR 路由追踪** | 非特权 ICMP Socket 设置 `IP_TTL` / `IPV6_UNICAST_HOPS` 逐跳探测（可选 UDP 模式） | 原生 ICMP API 设置 `IP_OPTION_INFORMATION.Ttl` 逐跳探测 |
| **TCPing** | 跨平台 Tokio 非阻塞 `TcpSocket` + `Instant` | 同左（跨平台统一实现） |
| **本机网络与代理信息** | `getifaddrs` + SystemConfiguration / `scutil` + CoreWLAN（Wi-Fi 扩展，优雅降级） | IP Helper API（`GetAdaptersAddresses`）+ 注册表/WinHTTP 代理查询 |

> **研发优势**：开发者在当前 Windows 电脑上直接执行 `cargo test` 和 `npm run tauri dev`，即可完整验证 UI 交互、状态机、RingBuffer、SQLite 异步落盘与全部拨测逻辑。

### 5.2 GitHub Actions 自动化构建与公证流水线
- **PR / Push 阶段**：并行执行 `windows-latest` 与 `macos-latest` 的 `cargo check`、`cargo test`、前端 `tsc --noEmit` 与 `vite build`，提前拦截 macOS 专属编译问题。
- **Release 阶段（推送 `v*` Tag 触发 `macos-latest`）**：
  1. 交叉/原生编译 `aarch64-apple-darwin` 与 `x86_64-apple-darwin`；
  2. 使用 `lipo` 或 Tauri `--target universal-apple-darwin` 合并通用二进制；
  3. 从 GitHub Secrets 导入 Apple Developer ID Application 证书与私钥至临时 Keychain，执行代码签名（`--options runtime` + entitlements）；
  4. 生成 `.dmg` 安装镜像；
  5. 调用 `xcrun notarytool submit --wait` 提交苹果公证；
  6. 执行 `xcrun stapler staple` 装订公证票据并校验 `spctl --assess`；
  7. 上传 `.dmg` 至 GitHub Release，自动计算 `SHA256` 并提交 PR/更新至 Homebrew Cask Tap 仓库。

---

## 6. 推荐仓库目录结构（Monorepo / Cargo Workspace）

```text
netpulse/
├── docs/
│   └── PRD-and-Architecture.md      # 本文档
├── .github/
│   └── workflows/
│       ├── ci.yml                   # Windows + macOS 双平台检查与测试
│       └── release-macos.yml        # Universal DMG 签名、公证与 Homebrew 更新
├── crates/
│   └── netpulse-core/               # 纯 Rust 核心拨测引擎（可独立复用/做 CLI）
│       ├── Cargo.toml
│       └── src/
│           ├── lib.rs
│           ├── clock.rs             # 单调时钟封装与计时规范
│           ├── stats.rs             # RingBuffer + Welford 增量统计器
│           ├── scheduler.rs         # TaskManager + 双级 Semaphore + CancellationToken
│           ├── storage/             # SQLite WAL 异步批量 Writer 与清理策略
│           ├── geoip/               # 离线 MMDB 读取 + LRU 缓存
│           ├── probes/              # ping / tcping / mtr / dns / http
│           └── platform/            # PAL: macos.rs / windows.rs
├── src-tauri/                       # Tauri v2 宿主壳（极薄胶水层）
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs
│       ├── commands.rs              # Tauri IPC Command 注册
│       ├── events.rs                # 节流 Event Emitter
│       └── tray.rs                  # macOS 菜单栏状态栏模块
├── src/                             # 前端界面 (React + TypeScript + Vite)
│   ├── components/                  # 通用组件、高性能 Canvas 折线图、瀑布图
│   ├── features/
│   │   ├── netinfo/                 # 本机网络信息面板（含隐私打码）
│   │   ├── ping/
│   │   ├── tcping/
│   │   ├── mtr/
│   │   ├── dns/
│   │   ├── http/
│   │   ├── monitor/                 # 多目标监控看板
│   │   ├── toolbox/                 # 常用端口速检 / CIDR 计算 / Whois
│   │   └── history/                 # 历史回放 / 收藏夹 / 导出
│   └── App.tsx
├── Cargo.toml                       # Cargo Workspace 根配置
└── package.json
```

---

## 7. 开发里程碑（Roadmap）

| 阶段 | 核心交付内容 | 验收标准 |
| :--- | :--- | :--- |
| **M1（核心闭环）** | Workspace 工程脚手架、单调时钟/RingBuffer/Welford 统计器、SQLite WAL 异步落盘、本机网络信息面板、Ping、TCPing | Windows 本地 `npm run tauri dev` 可用，macOS CI 编译通过；24h 模拟压测内存平稳 |
| **M2（路由与报告）** | MTR 引擎（免 Root ICMP/UDP、异步 PTR、离线 MMDB）、历史回放、收藏夹分组、多格式报告导出 | 一键复制标准 MTR 文本表；断网环境下仍可离线显示 ASN/地区 |
| **M3（诊断工作台）** | DNS 多源对比、HTTP/HTTPS 耗时瀑布图与 TLS 证书告警、多目标监控看板、快捷工具箱 | 支持一键排查“本地-网关-DNS-目标”全链路 |
| **M4（原生体验与发布）** | macOS 菜单栏迷你模式、GitHub Actions Universal Binary 签名公证 DMG、Homebrew Cask Tap | DMG 在未关闭 Gatekeeper 的 Mac 上双击直开，体积控制在 8–15 MB |

---

## 8. 后续待定细节（进入 M1 前可选确认）
1. **最终产品名称与 Bundle ID**：例如 `NetPulse` / `dev.netpulse.app`（用于 `tauri.conf.json`、Apple 证书与 Homebrew Cask 命名）。
2. **离线 GeoIP 数据源**：默认集成精简版开源库（如 GeoLite2-ASN/City 或 db-ip lite 精简包），确保打包增量控制在 **3–8 MB** 以内。
3. **默认保留策略**：SQLite 历史默认保留 **30 天** 或最大 **500 MB**，均可在设置页调整。
