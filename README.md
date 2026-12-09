# Safari OneTab (`OneTab Local`)

纯本地运行的原生 Safari Web Extension（Manifest V3）：点击工具栏图标一键收纳当前窗口所有标签页，释放内存并随时恢复，无需任何本地后台服务，无任何外网请求。

## 目录结构

```text
safari-onetab/
├── web/                    # 扩展源码（单一事实来源）
│   ├── manifest.json       # Manifest V3 配置（tabs + storage + contextMenus + commands）
│   ├── background.js       # 多种收纳模式、右键菜单、快捷键、窗口保活关闭
│   ├── popup.html          # 工具栏图标弹出菜单
│   ├── popup.css           # 弹窗浅色/深色主题样式
│   ├── popup.js            # 弹窗实时计数与快捷入口交互
│   ├── onetab.html         # 已收纳标签页管理界面
│   ├── onetab.css          # 自适应浅色/深色主题样式
│   ├── onetab.js           # 搜索、恢复、锁定、命名、导入/导出逻辑
│   └── icons/              # 扩展图标（16–512px）
├── tests/                  # 零依赖 Node 自动化回归测试套件
│   ├── run-tests.js        # 工程完整性与回归测试入口
│   ├── background.test.js  # 收纳模式、右键菜单、快捷键与存储测试
│   └── onetab.test.js      # 分组、删除、锁定、拖拽、改名、导入与配额回归测试
├── xcode-proj/             # macOS Safari Web Extension Xcode 容器工程
└── scripts/
    └── build.sh            # 一键同步源码、编译、安装并清理重复注册
```

## 日常开发与迭代

以后修改功能只需编辑 `web/` 下的文件，然后执行：

```bash
./scripts/build.sh
```

脚本会自动完成：
1. 校验 `manifest.json` 和 JS 语法，并运行 `node tests/run-tests.js` 全量回归测试
2. 将 `web/` 同步覆盖到 Xcode Extension `Resources/`
3. 使用 Xcode 自动签名（Apple Development）编译 Release 版
4. 覆盖安装到 `~/Applications/OneTab Local.app` 并清理 `build-out/`，避免 Safari 出现重复扩展项
5. 校验代码签名与 PlugInKit 注册

如在没有 Apple 开发者证书的机器上临时构建，可运行：

```bash
./scripts/build.sh --adhoc
```

## 首次签名说明（新机器）

为避免把个人 Apple Developer Team ID 提交进仓库，`project.pbxproj` 中不保存 `DEVELOPMENT_TEAM`。首次构建时任选其一即可：

1. 在仓库根目录创建本地文件 `.signing.local`（已被 `.gitignore` 忽略），写入：
   ```text
   DEVELOPMENT_TEAM=<你的10位TeamID>
   ```
   然后运行 `./scripts/build.sh`
2. 或通过环境变量临时传入：
   ```bash
   DEVELOPMENT_TEAM=<你的10位TeamID> ./scripts/build.sh
   ```
3. 如未登录 Apple 开发者账号，先在 Xcode 设置（`Cmd + ,`）→ **Accounts** 登录，或直接使用 `./scripts/build.sh --adhoc` 进行本地签名构建。

## 已实现功能

- **工具栏弹出菜单**：点击图标即可直接打开 OneTab 页面（自动固定为标签栏最左侧的极小图标页，不收纳任何标签），并显示已收纳统计与各范围可收纳数量，支持按需收纳当前窗口全部、仅当前标签页、除当前外的其他标签、右侧标签页、所有窗口
- **右键菜单**：在网页空白处或工具栏图标右键「OneTab Local」可打开 OneTab 页面或按范围收纳；在网页超链接上右键可直接「将此链接加入 OneTab」
- **快捷键**：`Option + Shift + O` 打开 OneTab 页面，`Option + Shift + S` 仅收纳当前标签页
- **窗口保活与静默收纳**：收纳当前页且窗口仍有其他标签时静默关闭不打断阅读；若窗口只剩最后一个标签则自动打开 OneTab 保活窗口
- 列表页支持：新建空分组、「打开后保留」持久化开关、单条点击恢复（`Cmd` 点击后台打开并保留）、单条标签页重命名、拖拽排序与跨分组移动、恢复全部、分组命名、锁定防误删、单个/整组一键删除与 6 秒内撤销
- 实时搜索（匹配分组名、标题、网址）
- 支持页面内收纳当前窗口 / 收纳所有窗口
- 复制 Markdown、导出 JSON 备份、导入备份（支持直接选择 `.json` / `.txt` / `.md` 备份文件，或粘贴 JSON / Markdown / URL 批量导入）
- 自动适配 macOS 浅色与深色模式
