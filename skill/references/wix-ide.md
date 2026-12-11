# Wix IDE 代码读取指南

## 地址与识别

- 标准入口：`https://ide.wix-code.com/<siteId>?branchId=00000000-0000-0000-0000-000000000000`
- 本项目 `siteId=a54fa542-47fa-4519-8bb0-a31d01b1c0cd`。
- 标签页标题为 `Wix IDE | my-site-129`；`wixctl` 用 `ide\.wix-code\.com` 匹配。
- 若标签不存在：`node scripts/wixctl.mjs open ide`（新开一个只读工作标签，不碰用户原标签）。

## 已验证的文件树（2026-12-10）

```
USER-CODE
├─ .wix
├─ src
│  ├─ backend
│  ├─ pages
│  │  ├─ Contact.gkhrc.js
│  │  ├─ Home Backup.epwgx.js
│  │  ├─ Home.c1dmp.js
│  │  ├─ masterPage.js
│  │  ├─ Products (Item).t3l3v.js
│  │  ├─ Products (List).ki93z.js
│  │  └─ Training.gplku.js
│  ├─ public
│  └─ styles
│     └─ global.css
├─ .pnp.cjs
├─ jsconfig.json
└─ README.md
```

- 页面代码文件名带哈希后缀，读取时用完整名称（含 `.js`）。
- `Home.c1dmp.js` 实测为空文件；`Home Backup.epwgx.js` 是另一份页面代码。

## 读取单个文件（推荐）

```bash
node scripts/wixctl.mjs read ide "global.css" .tmp/global.css
```

内部流程：

1. `Ctrl+P` 快速打开，输入文件名，回车；
2. 从可见 DOM 校验标签/编辑区出现该文件名，避免读到上一个文件；
3. 清空剪贴板并写入哨兵值 → 点击编辑区 → `Ctrl+A` → `Ctrl+C`；
4. PowerShell `Get-Clipboard -Raw` 写 UTF-8 文件；
5. 若内容仍是哨兵值，标记 `EMPTY_FILE`（文件为空，不是失败）。

已验证：`global.css` 9074 字符、`jsconfig.json` 655 字符（保留缩进）、`Home.c1dmp.js` 为空。

读取当前已打开文件：

```bash
node scripts/wixctl.mjs copyall ide .tmp/current.txt
```

## 浏览与搜索（只读）

| 操作 | 快捷键 | 说明 |
|---|---|---|
| 快速打开 | `Ctrl+P` | 输入文件名，回车打开 |
| 全局搜索 | `Ctrl+Shift+F` | 输入关键词，读结果列表，不点“替换” |
| 文件树 | `Ctrl+Shift+E` | 资源管理器 |
| 搜索面板 | `Ctrl+Shift+F` | 只查看匹配行 |
| 关闭当前标签 | `Ctrl+F4` | 只关编辑标签，不删文件 |

`wixctl dom ide .tmp/tree.txt` 可导出当前可见文件树；`wixctl click ide styles` 可展开目录。

## 状态栏含义

- `Sync site (last synced … minutes ago)`：代码与站点同步状态，**不要点击**。
- `Sync site` 旁的云图标、`remote`、`Prettier`、`Layout: US`、`JavaScript`：环境指示，无需操作。
- 左下角 `0 0` 为问题/警告计数，可读取用于代码健康检查。

## 禁止动作

- `Ctrl+S` 保存：会把改动同步进站点，属于修改。
- 点击 `Sync site`、源代码管理（`Ctrl+Shift+G`）里的 Commit/Push、终端命令。
- 点击“删除文件/重命名/新建文件夹”等写操作（除非用户明确要求“制作”）。
- 在搜索面板点“全部替换”。

## 常见问题

- **剪贴板只有换行**：文件本身为空，或焦点不在编辑区；先 `copyall` 验证，再重试 `read`。
- **读到上一个文件的内容**：`read` 的校验会拦截并输出 `OPEN_UNVERIFIED`；确认文件名拼写后重试。
- **文件树节点找不到**：DOM 快照是瞬时的，先 `dom` 重新获取，再 `expand` 父目录。
- **IDE 打开空白**：等待 2–3 秒或按 `Ctrl+R` 刷新标签页；不要重新登录。
