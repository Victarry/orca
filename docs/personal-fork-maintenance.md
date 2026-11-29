# 自用 Orca Fork 长期维护手册与底座交付总结

本文档面向基于 `stablyai/orca` 长期维护的自用 Fork（`origin = Victarry/orca`、`upstream = stablyai/orca`），沉淀分支模型、低冲突代码边界、本地持久化代码签名证书配置、一键构建/安装/回滚脚手架，以及 Item #10 长期维护底座的完整交付与验证记录。

---

## 1. 仓库拓扑与分支模型

### 1.1 本地仓库布局

- **原始主仓库（稳定日常基线，禁止直接做实验改动）**：`/Users/user/Projects/Cowork/orca`（当前检出 `release/v1.4.274` @ `bbbadd2d66`）
- **独立维护 Worktree**：`/Users/user/Projects/Cowork/.worktrees/orca-plane-native`
- **长期自用主分支**：`personal/main`（由 `feat/plane-native-integration` @ `1c53068722` 分出；保留 `feat/plane-native-integration` 原指向便于追溯）
- **Git 冲突记忆**：共享 git 仓库已开启 `git config rerere.enabled true`，后续跨 release tag 重放补丁栈时，已解决过的重复冲突会自动复用解决方案。

### 1.2 升级上游 Release Tag 标准流程

当 `upstream` 发布新版本（例如 `v1.4.280`）时，推荐采用「新建版本分支重放补丁栈 → 门禁与双开验证 → 前进 `personal/main`」的线性维护模型：

```bash
cd /Users/user/Projects/Cowork/.worktrees/orca-plane-native

# 1. 拉取上游最新 tag（不要覆盖本地 personal/main）
git fetch upstream --tags

# 2. 从当前 personal/main 切出新版本重放分支（保留旧 personal/main 随时可回退）
git checkout -b personal/v1.4.280 personal/main

# 3. 将自用补丁栈（从上一个上游基线到 HEAD）重放到新 tag
git rebase --onto v1.4.280 <old-upstream-base-commit> personal/v1.4.280
# 如遇冲突：解决后 `git add` && `git rebase --continue`（rerere 会自动记录消解方案）

# 4. 跑变更门禁与回归单测
pnpm check:changed --base=v1.4.280

# 5. 先打 Dev 隔离版安装验证（不退出、不碰日常 /Applications/Orca.app）
node scripts/personal-build-mac.mjs --channel dev --install
# 双击打开 /Applications/Orca Plane Dev.app 确认 GUI / Plane / Bot / CLI 正常

# 6. 验证无误后快进更新 personal/main
git checkout personal/main
git merge --ff-only personal/v1.4.280
```

### 1.3 向个人远端 `origin` 推送参考命令（按需手动执行）

> 本地维护脚本默认**不会**自动执行 `git push`。`personal/main` 可在人工确认验证通过后手动推送备份到 `origin`（当前 `personal/main` 已手动同步过 `origin/personal/main`）：

```bash
cd /Users/user/Projects/Cowork/.worktrees/orca-plane-native

# 推送长期自用主分支（如刚刚 rebase 过历史，请使用 --force-with-lease 而非 --force）
git push -u origin personal/main

# 可选：同步保留版本里程碑分支或轻量备份 tag
git push origin personal/v1.4.280
```

---

## 2. 保持低冲突的代码边界规范

为了在每次升级上游 `v1.4.xxx` 时把 merge/rebase 冲突降到最低，所有自用定制严格遵循以下边界：

1. **核心业务逻辑独立成文件/目录**：
   - 自建 Plane 集成集中在 `src/shared/plane/`、`src/main/plane/`、`src/main/ipc/plane/`、`src/main/runtime/rpc/methods/integrations/plane/`、`src/cli/plane/`。
   - 自用身份与隔离策略集中在 `src/shared/app-lifecycle/identity/personal-dev-identity.ts`、`src/main/startup/profile-startup/personal-dev-user-data.ts`、`src/main/updater/local-build-auto-update-policy.ts`。
   - 一键本机构建脚本独立在 `scripts/personal-build-mac.mjs`、`scripts/personal-build-mac-staged.mjs` 与 `tests/tools/personal-build-mac.test.mjs`。
2. **上游热文件只做「极薄」钩子调用**：
   - `src/main/startup/configure-process.ts` 仅插入 1 行 `applyPersonalDevUserDataPath(app)`。
   - `src/main/updater/` 各生命周期类仅在入口处加 1 行 `isCurrentBuildAutoUpdateDisabled()`，绝不改写官方 release/rc/hourly/daily 更新状态机。
   - `config/electron-builder.config.cjs` 所有 Dev 身份覆盖均由 `ORCA_PERSONAL_DEV === '1' && !isMacRelease && !isWinDevChannel` 门控；本地持久证书批处理加速仅在 `!isMacRelease && CSC_NAME`（非 `-`）时复用 `sign-mac-app.mjs` 并设置 `mac.timestamp = 'none'`，官方 release/dev-channel 构建路径 100% 零改动。
3. **遵守仓库门禁与 Ratchets**：
   - `.ts` 文件保持 ≤ 300 有效行（`.mjs` ≤ 600 行），不在 `src/main/` 热路径新增同步 FS 调用，不使用未声明 rationale 的类型断言。
   - 每次提交前运行 `pnpm check:changed --base=<upstream-base>` 保证 0 违规。

---

## 3. 在 macOS「钥匙串访问」一次性创建本地持久代码签名证书

使用 ad-hoc（`-`）签名时，每次重新构建都会生成新的 `cdhash`，导致 macOS TCC 隐私权限（桌面/文稿/下载目录、辅助功能、录屏、本地网络）以及 Keychain `safeStorage` 加密凭据需要重新授权。

一次性创建一个本机自签名代码签名证书 **`Orca Personal Local Sign`** 后，`scripts/personal-build-mac.mjs` 会自动检测并使用该证书，跨重建保持稳定签名身份：

1. 打开 macOS **钥匙串访问（Keychain Access）**（可通过 Spotlight 搜索 `Keychain Access` 或执行 `open -a "Keychain Access"`）。
2. 菜单栏选择：**钥匙串访问 → 证书助理 → 创建证书...（Certificate Assistant → Create a Certificate...）**。
3. 按如下配置填写：
   - **名称（Name）**：`Orca Personal Local Sign`（与脚本默认自动探测名称完全一致）
   - **身份类型（Identity Type）**：`自签名根证书（Self Signed Root）`
   - **证书类型（Certificate Type）**：`代码签名（Code Signing）`
   - 勾选 **让我覆盖默认值（Let me override defaults）** → 有效期可设为例如 `3650` 天，其余步骤默认下一步；最后一步「指定证书位置」选择 **登录（login）** 钥匙串。
4. 创建完成后，在「登录 → 我的证书」中双击 `Orca Personal Local Sign` → 展开 **信任（Trust）** → 将 **代码签名（Code Signing）** 设为 **始终信任（Always Trust）**。
5. 在终端验证证书已被系统识别：

```bash
security find-identity -v -p codesigning
# 应看到类似：1) <40位指纹> "Orca Personal Local Sign"
```

> 之后运行 `scripts/personal-build-mac.mjs` 无需额外传参即可自动使用该证书；如需临时切换其他证书或强制 ad-hoc，可传 `--sign-identity "<名称>"`、`--sign-identity -` 或设置环境变量 `ORCA_PERSONAL_SIGN_IDENTITY`。

### 3.1 本地证书批处理签名提速原理

- 此前在 `!isMacRelease` 且启用 `CSC_NAME="Orca Personal Local Sign"` 时，`config/electron-builder.config.cjs` 未启用 `sign-mac-app.mjs` 自定义签名器，导致回落到 `@electron/osx-sign` 默认逐文件模式（`batchCodesignCalls: false`）且每个文件默认附加 `--timestamp` 请求 Apple 远程 TSA，880+ 个二进制/资源文件串行签名耗时约 **15 分钟**。
- 现已在 `config/electron-builder.config.cjs` 中为本地持久证书（`!isMacRelease && CSC_NAME` 且不为 `-`）复用 `config/scripts/desktop-distribution/macos/sign-mac-app.mjs`（启用 `batchCodesignCalls: true` 按签名层级合并 `codesign` 调用），并设置 `mac.timestamp = 'none'` 跳过本地自签证书不必要的 Apple TSA 远程请求，同时完整保留 `entitlements.mac.plist`、`serve-sim` 辅助 entitlements 以及嵌套 Helper / `Orca Agents.app` / `Orca Computer Use.app` 的签名完整性。
- 实测本机 Dev 构建的签名阶段已从约 **15 分钟**降至 **18.6 秒**（`codesign -dvv` 显示 `Authority=Orca Personal Local Sign`，`codesign --verify --deep --strict --verbose=2` 退出码 0）。

---

## 4. 一键构建、安装与回滚脚本用法

脚本位置：`scripts/personal-build-mac.mjs`（同时在 `package.json` 注册了 `pnpm run build:mac:personal`）。

### 4.1 常用命令速查

```bash
cd /Users/user/Projects/Cowork/.worktrees/orca-plane-native

# 查看完整中英文帮助
node scripts/personal-build-mac.mjs --help

# 仅打印执行计划（不写任何文件）
node scripts/personal-build-mac.mjs --channel dev --dry-run
node scripts/personal-build-mac.mjs --channel prod --dry-run

# 仅构建 Dev 隔离包到 dist/（默认 channel=dev、默认不安装到 /Applications/）
node scripts/personal-build-mac.mjs

# 构建、签名并安装 Dev 隔离版到 /Applications/Orca Plane Dev.app（绝不碰 /Applications/Orca.app）
node scripts/personal-build-mac.mjs --channel dev --install

# 跳过快速回归单测以加速迭代构建
node scripts/personal-build-mac.mjs --channel dev --install --skip-tests

# 最小断连窗口升级正式版两步法（推荐，见 4.1.1）：
# Step 1：正式版正常运行期间后台编译、批处理签名并暂存到 dist/mac-arm64/Orca.app
node scripts/personal-build-mac.mjs --channel prod
# Step 2：手动退出 /Applications/Orca.app 后约 7~10 秒完成校验、备份与原子替换
node scripts/personal-build-mac.mjs --channel prod --install-only

# 一步式构建并安装正式自用版到 /Applications/Orca.app（要求全程保持 Orca.app 未运行）
node scripts/personal-build-mac.mjs --channel prod --install

# 正式版异常时一键原子回滚（仅限 --channel prod，同样强制检查 Orca.app 未运行）
node scripts/personal-build-mac.mjs --channel prod --rollback

# 通过 pnpm 入口调用
pnpm run build:mac:personal -- --channel dev --dry-run
```

#### 4.1.1 最小断连窗口升级正式版两步法（`--install-only`）

日常升级 `/Applications/Orca.app` 时无需在编译打包期间关闭正式版，推荐使用两步法把停机窗口压缩到 ~10 秒：

1. **Step 1（后台编译签名，不碰 `/Applications/Orca.app`）**：
   ```bash
   node scripts/personal-build-mac.mjs --channel prod
   ```
   - 在 `/Applications/Orca.app` 正常运行期间执行快速回归单测、构建桌面产物与单架构原生助手、使用本地持久证书批处理签名并暂存到 `dist/mac-arm64/Orca.app`（及 `dist/orca-macos-arm64.dmg`）。
   - 可随时用 `node scripts/personal-build-mac.mjs --channel prod --install-only --dry-run` 预演安装步骤并检查暂存包状态。
2. **Step 2（退出正式版后 ~10 秒原子替换）**：
   - 手动退出 `/Applications/Orca.app`（脚本绝不强杀运行中的实例）。
   - 执行：
     ```bash
     node scripts/personal-build-mac.mjs --channel prod --install-only
     ```
   - 脚本跳过编译/单测/打包，依次执行严格前置校验：
     1. 校验 `dist/mac-arm64/Orca.app` 存在；
     2. 校验 `Contents/Info.plist` 的 `CFBundleIdentifier` 与目标 channel 严格匹配（严防 Dev/Prod 混装）；
     3. 校验 `Contents/Resources/orca-local-build.json` 存在且 `platform`、`architecture`、channel 与当前 `HEAD` commit 匹配（如确需安装旧 commit 的暂存包，可显式加 `--allow-commit-mismatch`）；
     4. 校验 `codesign --verify --deep --strict` 通过；
   - 通过后检查 `/Applications/Orca.app` 未运行 → `ditto` 备份旧版到 `/Applications/Orca.prev.app` → `ditto` 原子替换 `/Applications/Orca.app` → 安装后 `codesign --verify --strict` + 内置 CLI 烟测。实测纯安装阶段仅需约 **7~10 秒**。

### 4.2 双通道隔离与安全机制一览

| 维度                              | `--channel dev`（默认）                                                      | `--channel prod`                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 构建环境变量                      | `ORCA_PERSONAL_DEV=1` + `ORCA_LOCAL_BUILD_VERSION`                           | 清除 `ORCA_PERSONAL_DEV` + `ORCA_LOCAL_BUILD_VERSION`                 |
| `CFBundleIdentifier`              | `com.stablyai.orca.plane-dev`                                                | `com.stablyai.orca`                                                   |
| `CFBundleName` / `DisplayName`    | `Orca Plane Dev`                                                             | `Orca`                                                                |
| URL Scheme                        | `orca-plane-dev://`（不抢占 `orca://`）                                      | `orca://`                                                             |
| `Orca Agents.app` Bundle ID       | `com.stablyai.orca.plane-dev`                                                | `com.stablyai.orca`                                                   |
| `Orca Computer Use.app` Bundle ID | `com.stablyai.orca.plane-dev.computer-use`                                   | `com.stablyai.orca.computer-use`                                      |
| 默认 `userData` 目录              | `~/Library/Application Support/orca-plane-dev`                               | `~/Library/Application Support/orca`                                  |
| 默认 Bot 目录                     | `~/Library/Application Support/orca-plane-dev/bots`（不碰 `~/.orca/bots`）   | `~/.orca/bots`                                                        |
| 打包内 CLI 默认指向               | `~/Library/Application Support/orca-plane-dev`（`ORCA_USER_DATA_PATH` 优先） | `~/Library/Application Support/orca`                                  |
| 安装目标                          | `/Applications/Orca Plane Dev.app`                                           | `/Applications/Orca.app`（先备份 `/Applications/Orca.prev.app`）      |
| 官方自动更新                      | 默认禁用（可设 `ORCA_ENABLE_LOCAL_AUTO_UPDATE=1` 临时开启调试）              | 本地 `-local.` 版本默认禁用（可设 `ORCA_ENABLE_LOCAL_AUTO_UPDATE=1`） |

### 4.3 自动更新保护说明

- 所有包含 `-local.` 预发布标识的自建版本（以及打包的 `Orca Plane Dev.app`）默认跳过 `electron-updater` 初始化、周期检查、Nudge 弹窗、后台下载与退出自动安装；手动点击检查更新时优雅返回 `not-available`，不会被官方正式包意外覆盖。
- 仅在显式设置 `ORCA_ENABLE_LOCAL_AUTO_UPDATE=1` 时才会重新启用自动更新流程用于调试。

---

## 5. Item #10 完整交付与验证总结

### 5.1 提交链（`personal/main`，基于 `feat/plane-native-integration` @ `1c53068722`）

1. `8a1062c23c` — `feat(updater): disable official auto-updates by default for local self-built versions`
   - 新增 `src/shared/app-lifecycle/identity/personal-dev-identity.ts` 与 `src/main/updater/local-build-auto-update-policy.ts`
   - 在 `updater-setup.ts`、`updater-scheduling.ts`、`updater-menu-checks.ts`、`updater-download-install.ts`、`updater-required-restart.ts`、`updater-remote-status.ts`、`updater-nudge.ts`、`updater-build-selection.ts` 接入薄门控
   - 补齐 `src/main/updater/local-build-auto-update-policy.test.ts`（17 条用例）
2. `ba0e154939` — `feat(packaging): isolate personal dev macOS bundle, userData, bots, and CLI defaults`
   - `config/electron-builder.config.cjs` + `config/scripts/desktop-distribution/macos/mac-build-compatibility.cjs` + `config/scripts/native-build/macos/build-computer-macos.mjs` 支持 `ORCA_PERSONAL_DEV=1` 全链路打包隔离与 `--single-arch`
   - `resources/darwin/bin/orca` 动态读取 `CFBundleExecutable`，兼容 `Orca` 与 `Orca Plane Dev`
   - `src/main/startup/profile-startup/personal-dev-user-data.ts` + `src/main/startup/configure-process.ts` 在 `acquireSingleInstanceLock` 之前自动隔离 `userData` 到 `~/Library/Application Support/orca-plane-dev`（尊重 `--user-data-dir` 与显式 `ORCA_USER_DATA_PATH`，忽略继承自日常版终端的 `ORCA_RUNTIME_SOURCE_PROFILE_PATH`）
   - 适配 `macos-tcc-prompt-watch.ts`、`macos-daemon-launchd.ts`、`notification-system-settings-link.ts`
   - `src/cli/cli-version.ts` + `src/cli/runtime/profile/metadata.ts` 让打包内 Dev CLI 默认解析到 `orca-plane-dev` 且保留 `ORCA_USER_DATA_PATH` 最高优先级
   - 补齐 `personal-dev-user-data.test.ts`、`metadata.test.ts` 与 `bot-home.test.ts` 隔离测试
3. `11b95c46dd` — `feat(scripts): add one-click personal macOS build, install, and rollback script`
   - 新增 `scripts/personal-build-mac.mjs`、注册 `package.json` `build:mac:personal`、补齐 `tests/tools/personal-build-mac.test.mjs`（13 条用例）
4. `c241fe7462` — `docs: add personal fork maintenance guide and delivery summary`（`docs/personal-fork-maintenance.md`）
5. `75eabab7d7` — `feat(plane): add independent plane-issue toggle to worktree card display and show menus`
   - 完整参照 `'jira-issue'` 接入独立卡片属性 `'plane-issue'`（`WorktreeCardProperty`、`card-properties.ts`、`workspace-view-options.ts`、`workspace-card-facts.ts`、`persisted-ui-state-types.ts`、`wsl-move-ui-dispositions.ts`、`ui-state-schema-parity-checks.ts`）
   - 在 `normalize-loaded-ui-state.ts` 增加 `_planeIssueWorktreeCardPropertyDefaulted` 一次性回填迁移，升级已有 profile 默认勾选且尊重后续显式取消勾选
   - 在侧栏卡片控制器/详情/模板/菜单（`use-worktree-card-controller.ts`、`use-worktree-card-secondary-details.ts`、`worktree-card-details-items.tsx`、`build-workspace-card-facts.ts`、`default-workspace-card.json`、`sidebar-workspace-option-items.ts`、`activity-thread-hover-card.tsx`）与移动端 `workspace-option-controls-copy.ts`、全部 11 套桌面端与 11 套移动端 locale 完成独立开关与本地化补齐
   - 补齐 `card-properties.test.ts`、`normalize-loaded-ui-state.test.ts`、`plane-issue-card-display.test.tsx`（3 个新测试文件 / 7 条用例），验证关闭 GitHub & Jira 但开启 Plane 时仍显示 Plane 徽标、关闭 Plane 时隐藏

### 5.2 验证证据

1. **单测全绿**：
   - Item #10 底座专项：`vitest run` 覆盖 `src/main/updater/` 全量、`personal-dev-user-data.test.ts`、`bot-home.test.ts`、`bot-preamble.test.ts`、`metadata.test.ts`、`personal-build-mac.test.mjs` 及全部 Plane 测试 — **15 个测试文件 / 99 条用例全部通过**。
   - 追加 `plane-issue` 卡片开关专项：`card-properties.test.ts`、`normalize-loaded-ui-state.test.ts`、`plane-issue-card-display.test.tsx` — **3 个测试文件 / 7 条用例全部通过**。
2. **仓库门禁全绿**：`pnpm check:changed --base=bbbadd2d66 --force` — **53/53 项全部通过**（format、oxlint、全部 5 个 tsconfig 类型检查、changed-code quality、全部 ratchets、桌面端与移动端 localization catalogs/coverage/extraction、RPC params catalog、test file runners、import boundaries、unit tests）。
3. **Dry-run 校验**：`--channel dev --dry-run`、`--channel prod --dry-run`、`--channel prod --rollback --dry-run` 均输出完整准确计划且零写入。
4. **端到端 Dev 构建与安装实测（含 `75eabab7d7` 独立 `plane-issue` 开关）**：
   - 实际运行 `node scripts/personal-build-mac.mjs --channel dev --install`，生成 `dist/mac-arm64/Orca Plane Dev.app`（版本 `1.4.273-local.1795930156569.75eabab7d70e`）与 `dist/orca-plane-dev-macos-arm64.dmg`，并原子安装到 `/Applications/Orca Plane Dev.app`。
   - `rg -c "plane-issue" "/Applications/Orca Plane Dev.app/Contents/Resources/app.asar"` 确认已打入最新构建产物（命中 5 处）。
   - `defaults read "/Applications/Orca Plane Dev.app/Contents/Info.plist"` 实测确认：
     - `CFBundleIdentifier = com.stablyai.orca.plane-dev`
     - `CFBundleName = Orca Plane Dev`
     - `CFBundleDisplayName = Orca Plane Dev`
     - `CFBundleExecutable = Orca Plane Dev`
     - `CFBundleURLSchemes = ("orca-plane-dev")`
     - `Orca Agents.app` `CFBundleIdentifier = com.stablyai.orca.plane-dev`
     - `Orca Computer Use.app` `CFBundleIdentifier = com.stablyai.orca.plane-dev.computer-use`
   - `codesign --verify --strict --verbose=2 "/Applications/Orca Plane Dev.app"` 与 `Orca Agents.app` 均返回 `valid on disk`、`satisfies its Designated Requirement`。
   - 干净环境 CLI 隔离实测（在 `/Applications/Orca.app` 正常运行状态下）：
     - `env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" plane --help` 正常列出 13 个子命令；
     - `env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" status --json` 返回 `app.running: false`（未误连到运行中的日常版 PID `23963`）；
     - `env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" plane projects` 明确指向 `/Users/user/Library/Application Support/orca-plane-dev/orca-runtime.json`；
     - `env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" profile --help` 经 `Contents/MacOS/Orca Plane Dev` Electron 节点模式正常运行；
     - 显式 `ORCA_USER_DATA_PATH=<custom>` 时优先指向 `<custom>/orca-runtime.json`。
5. **安全边界核验**：
   - `/Applications/Orca.app` 修改时间维持 `Nov 25 21:11:22 2026` 且 `codesign --verify --strict` 完好，全程未停止/覆盖/重启；
   - 原始仓库 `/Users/user/Projects/Cowork/orca` 保持干净且停在 `release/v1.4.274`；
   - Worktree `/Users/user/Projects/Cowork/.worktrees/orca-plane-native` 保持干净且停在 `personal/main`（后续由用户按需手动推送至 `origin/personal/main`）；脚本全程不自动执行 `git push`，未打印或泄漏任何密钥/Token。

---

## 6. 立即可用的双击双开验证指引

现在无需退出正在运行的 `/Applications/Orca.app`，也无需手敲 `--user-data-dir`，直接即可体验双开隔离：

1. **直接双击打开** Finder 中的 **`/Applications/Orca Plane Dev.app`**（或在任意终端——包括正式版 Orca 内置终端——直接执行 `open -a "/Applications/Orca Plane Dev.app"`）：
   - `personal-dev-user-data.ts` 会自动忽略指向正式版默认目录 `~/Library/Application Support/orca` 的 `ORCA_USER_DATA_PATH`，以及从父正式版 Orca 终端/会话继承的 `ORCA_USER_DATA_PATH`，不再误撞正式版单实例锁；
   - 如确需为 Dev 指定自定义隔离目录，可显式传入 `--user-data-dir=<path>`、专用环境变量 `ORCA_PERSONAL_DEV_USER_DATA_PATH=<path>`，或在外部普通终端中传入指向非默认目录的 `ORCA_USER_DATA_PATH=<path>`。
2. **确认与日常版同屏双开互不干扰**：
   - `/Applications/Orca.app` 保持正常运行不掉线；
   - `/Applications/Orca Plane Dev.app` 独立打开窗口，数据落在 `~/Library/Application Support/orca-plane-dev`，Bot 落在 `~/Library/Application Support/orca-plane-dev/bots`，不触碰 `~/.orca/bots`。
3. **验证外部终端 Dev CLI 自动连向 Dev 实例**：
   ```bash
   # 打开普通终端（或先 unset ORCA_CLI_COMMAND ORCA_USER_DATA_PATH），直调 Dev 包内 CLI：
   "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" status --json
   "/Applications/Orca Plane Dev.app/Contents/Resources/bin/orca" plane projects
   ```
   - 会直接连到 `Orca Plane Dev.app` 实例，而不影响日常版 `/Applications/Orca.app`。
4. **（可选推荐）创建本地持久签名证书**：按本文第 3 节在「钥匙串访问」创建 `Orca Personal Local Sign` 证书后，重跑 `node scripts/personal-build-mac.mjs --channel dev --install --skip-tests` 即可永久保留 TCC 与 `safeStorage` 授权。
