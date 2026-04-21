# ToDesk 强制隐私屏项目

这是一个围绕 **ToDesk 隐私屏强制开启** 的本地研究与实现目录，包含：

- 早期用于逆向验证的 **Frida 脚本**
- 自动等待并注入 Frida 的 **PowerShell 启动脚本**
- 基于 **AheadLibEx 的 `version.dll` 劫持方案**
- 已验证可命中普通进程与 `--isVideoSession=true` 视频会话进程的日志与 Hook 逻辑

本目录主要用于：

1. 分析 ToDesk 隐私屏开启流程
2. 验证普通隐私屏与显示路径的关键条件
3. 通过 DLL 劫持方式，在目标进程内强制推动隐私屏相关状态进入开启路径

**当前目标能力说明：**

- 支持 **免费版** 使用
- 支持 **跨账号使用**
- 即使是 **官方开通 VIP 也不支持的场景**，也尝试通过本项目强制拉起隐私屏相关能力

---

## 目录结构

```text
E:\Desktop\todesk
├── AheadLibEx_version
│   ├── AheadlibEx_version.slnx
│   ├── version.vcxproj
│   ├── version.vcxproj.filters
│   ├── version.vcxproj.user
│   ├── version.def
│   ├── version_x64.c
│   ├── version_x64_jump.asm
│   ├── version/
│   └── x64/
├── debug_privacy.js
├── debug_privacy_new.js
├── start_privacy_hook.ps1
└── start_privacy_hook_new.ps1
```

### 文件说明

#### `debug_privacy.js`
旧版 ToDesk 的 Frida 分析/验证脚本。

用于：
- Hook 旧版 ToDesk 隐私屏相关函数
- 验证 `privacy_screen`、`image_url`、`md5`、`currentMode` 等状态变化
- 验证旧版 `GetBuild`、`GetOsClass`、`ShowImage`、`CScreenUpdater::decide` 等关键路径

#### `debug_privacy_new.js`
新版 ToDesk 的 Frida 分析/验证脚本。

已按新版真实地址与偏移更新，当前主要用于：
- 验证新版 `GetOsClass`、`GetBuild`、`ShowImage`
- 验证新版 `CScreenUpdater::decide`
- 验证新版 `CLocalSession::timer dispatch`
- 验证新版 `SendClosePrivacy`
- 在 DLL 更新前，先快速确认新版逻辑是否仍可被强制拉起

#### `start_privacy_hook.ps1`
旧版 PowerShell 启动脚本。

用于：
- 自动轮询 ToDesk 视频会话进程
- 找到带 `--isVideoSession=true` 的进程后自动注入旧版 Frida 脚本

#### `start_privacy_hook_new.ps1`
新版 PowerShell 启动脚本。

用于：
- 自动轮询 `--isVideoSession=true` 视频会话进程
- 自动注入 `debug_privacy_new.js`

#### `AheadLibEx_version`
基于 AheadLibEx 生成的 `version.dll` 劫持工程。

当前已经做了如下增强：
- 主进程与视频会话进程命令行日志记录
- `--show` 进程弹窗测试逻辑
- `--isVideoSession=true` 进程的隐私 Hook 分支
- build/osClass/timer/close 等目标的 Hook 与状态种子逻辑
- 支持 **特征码优先、固定 RVA 回退** 的目标地址解析
- 固定日志输出到：
  - `C:\ProgramData\ToDesk\todesk_aheadlibex_version.log`

---

## 当前实现状态

### 1. Frida 路径
Frida 方案已用于前期验证，主要证明：

- `--isVideoSession=true` 进程才是实际视频会话进程
- 隐私屏相关逻辑会反复命中 `CLocalSession::timer`
- 强制写入以下状态能够推动隐私屏路径：
  - `privacy_screen = 1`
  - `image_url = "a"`
  - `image_md5 = "b"`
  - `currentMode = 0` 后再调用 `CScreenUpdater::decide(..., 1, ...)`

### 2. DLL 劫持路径
`AheadLibEx_version` 当前已经验证：

- 主进程可稳定加载劫持 `version.dll`
- `SYSTEM` 用户创建的 `--isVideoSession=true` 进程也会加载同目录下的 `VERSION.dll`
- 视频会话进程日志可写入固定路径：
  - `C:\ProgramData\ToDesk\todesk_aheadlibex_version.log`
- 已能在视频会话进程中安装：
  - build hook
  - osClass hook
  - timer hook
  - close hook
- 已加入：
  - 特征码搜索优先
  - 固定偏移回退
- 当前方向是让隐私屏能力可以在：
  - 免费版环境下使用
  - 跨账号场景下使用
  - 即便官方 VIP 本身不支持的场景中，也通过本项目尝试强制拉起

---

## 关键思路

目前强制隐私屏的核心逻辑大致是：

1. 只在 `--isVideoSession=true` 进程安装隐私相关 Hook
2. 强制环境判断通过：
   - build = `19045`
   - osClass = `3`
3. 在 timer 路径中写入：
   - `privacy_screen = 1`
   - `image_url = "a"`
   - `image_md5 = "b"`
4. 把 updater 的 `currentMode` 设回 `0`
5. 再主动调用：
   - `CScreenUpdater::decide(..., 1, ...)`

当前实现里，`show_image` 已改成 **不主动短路**，以尽量保留原始显示副作用。

---

## 编译方式

### AheadLibEx 劫持工程
使用 Visual Studio 2026 打开：

- `E:\Desktop\todesk\AheadLibEx_version\AheadlibEx_version.slnx`

建议配置：

- `Release | x64`

编译成功后，将输出的 `version.dll` 复制到 ToDesk 安装目录，例如：

- `C:\Program Files\ToDesk\`

---

## Frida 用法

### 旧版脚本

```powershell
powershell -ExecutionPolicy Bypass -File "E:\Desktop\todesk\start_privacy_hook.ps1"
```

### 新版脚本

```powershell
powershell -ExecutionPolicy Bypass -File "E:\Desktop\todesk\start_privacy_hook_new.ps1"
```

### 作用
脚本会持续轮询：

- 进程名为 `ToDesk.exe`
- 命令行包含 `--isVideoSession=true`

一旦找到目标视频会话进程，会自动注入对应版本的 Frida 脚本。

---

## DLL 劫持日志查看

统一日志文件：

```text
C:\ProgramData\ToDesk\todesk_aheadlibex_version.log
```

查看方式：

```powershell
Get-Content "C:\ProgramData\ToDesk\todesk_aheadlibex_version.log" -Tail 200
```

可重点关注以下日志关键词：

- `patch_thread_proc: start`
- `--isVideoSession=true`
- `stage1_build_hook: installed`
- `stage1_os_class_hook: installed`
- `privacy hooks enabled`
- `detour_local_timer session=`
- `seed_local_session:`
- `force_decision:timer`

---

## `--show` 弹窗测试

当前 `version_x64.c` 中已经添加了 `--show` 进程识别。

当 ToDesk 以包含 `--show` 的命令行启动时，会弹出：

- 标题：`ToDesk`
- 内容：`欢迎使用xxxx`

这部分仅用于验证命令行分流与 DLL 劫持逻辑是否正常触发。

---

## 特征码与回退策略

当前 Hook 目标地址解析已改成：

- **优先特征码搜索**
- **搜索失败时回退到固定 RVA**

涉及目标包括：

- `GetOsClass`
- `GetBuild`
- `ShowImage`
- `CScreenUpdater::decide`
- `CLocalSession::timer`
- `SendClosePrivacy`

这样做的好处是：

- 对小版本更新更稳
- 不完全依赖 `base + 固定偏移`
- 仍然保留当前已验证版本的回退路径

---

## 版本感知与 sig 表

当前 DLL 已支持：

- 读取宿主 `ToDesk.exe` 文件版本
- 按版本选择不同 sig 表与对象偏移

当前策略：

- **版本 >= 4.8.8.1**
  - 使用新版 sig 表
  - 使用新版对象偏移
- **低于该版本**
  - 使用旧版 sig 表
  - 使用旧版对象偏移

当前涉及的目标包括：

- `GetOsClass`
- `GetBuild`
- `ShowImage`
- `CScreenUpdater::decide`
- `CLocalSession::timer`
- `SendClosePrivacy`

这样做的好处是：

- 对新旧版本都能维持兼容
- 新版升级后可以通过新增 sig 表继续扩展
- 不完全依赖单一固定偏移

---

## 注意事项

1. `--isVideoSession=true` 进程通常由 **SYSTEM** 用户创建
   - 不要只看当前用户 `%TEMP%`
   - 本项目已改为固定日志路径，避免日志丢失

2. 不同 ToDesk 版本可能导致：
   - 特征码失效
   - 偏移失效
   - 显示链副作用变化

3. 如果视频会话进程已经加载：

```text
C:\Program Files\ToDesk\VERSION.dll
```

说明 DLL 劫持已经命中；同时看到：

```text
C:\Windows\System32\version.dll
```

说明系统原始 DLL 也被正常加载用于转发，这属于预期行为。

---

## 后续可继续做的事

- 清理调试日志，生成精简版 `version_x64.c`
- 将 Hook 安装改成更稳健的 trampoline / MinHook 风格实现
- 将短字符串 `a / b`、偏移和日志开关做成配置项
- 继续维护更多版本的 sig 表
- 对视频会话子进程做更细的阶段化日志

---

## 免责声明

本目录内容用于授权环境下的逆向分析、CTF / 安全研究、以及受控环境中的功能验证。

使用前请自行确认目标环境、权限范围及本地系统安全策略。
