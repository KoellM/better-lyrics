# Better Lyrics 非官方分支 · AI 歌词翻译

## 安装

本仓库的 `ai-translation` 分支提供 AI 翻译。`master` 跟踪[官方仓库](https://github.com/better-lyrics/better-lyrics)，官方商店版不包含此功能。这个分支沿用官方扩展 ID。如需同时使用两版，请使用不同的浏览器配置文件。

登录 GitHub，打开 [AI 分支构建记录](https://github.com/KoellM/better-lyrics/actions/workflows/Build.yml?query=branch%3Aai-translation)，选择一次成功的构建，从 Artifacts 下载对应浏览器的压缩包并解压。

- Chrome 或 Edge：在 `chrome://extensions` 或 `edge://extensions` 中开启开发者模式，加载解压后包含 `manifest.json` 的目录。
- Firefox：在 `about:debugging#/runtime/this-firefox` 中临时载入解压后的 `manifest.json`。退出浏览器后需要重新载入。

也可以使用 Node.js 22.12 或更高版本从源码构建。

```powershell
git clone --branch ai-translation https://github.com/KoellM/better-lyrics.git
Set-Location -LiteralPath better-lyrics
npm install
npm run build
```

构建产物分别位于 `dist/chrome`、`dist/edge` 和 `dist/firefox`。更新已加载的扩展后，请重新加载扩展并刷新 YouTube Music。

## 使用

1. 在扩展的「语言 → 翻译」中开启歌词翻译，选好目标语言。
2. 点击「翻译引擎」打开独立设置页。选择 **Chat Completions**（默认）或 **Responses**，输入接口地址、模型 ID 和服务商要求的密钥。填写 `https://example.com/v1` 时会按所选类型补全路径。粘贴以 `/chat/completions` 或 `/responses` 结尾的完整地址时会自动选中对应类型。仅本机的 `localhost` 与 `127.0.0.1` 允许使用 HTTP。
3. 点击「保存并使用 AI」，按浏览器提示允许访问所选的服务域名。拒绝权限后设置仍会保存在本机，再次点击保存即可重新授权。保存成功只说明本地配置已写入，下一次请求才会验证密钥和模型。
4. 可随时「切回内置翻译」。切换引擎会保留 AI 配置。相同端点的密钥留空时沿用已保存的值。更换端点时需要重新输入。要移除密钥，点击「清除已保存的密钥」。

切换接口类型时，扩展会更新完整地址的末尾路径。即使域名相同，只要端点改变，就需要重新填写服务商要求的密钥。两种接口分别缓存译文，切回原接口可以继续使用之前的缓存。Responses 请求带有 `store: false`，具体数据保留方式由服务商决定。

在「翻译提示词」中选择一种模式，点击「保存并使用 AI」后生效。两种内置提示词都可以展开查看。

- **默认** 用简短自然的译文传达原意，保留歌词中的意象、双关和重复句。
- **细致** 逐行识别语言，保留语气词、即兴唱词和和声。多语混唱时，保留句中已是目标语言的部分。
- **自定义** 输入自己的翻译要求，扩展会自动附加逐行对齐的输出规则。升级前保存的自定义提示词会继续生效。切换到内置模式后，自定义内容仍会保存在本机，不会随内置提示词发送。

流式传输适用于支持 SSE 的服务。译文按原行号分批显示，中断时保留已经收到的完整行。超时默认 90 秒，可设为 1 到 300 秒。流式模式按连续未收到译文的时长计算，其他请求按每批总时间计算。高级设置中的模型参数留空时由服务商决定。

歌词源已有的匹配译文优先。需要补译的歌词和提示词会发给选定的服务，可能产生费用。AI 失败时保留原文，罗马音功能仍独立运行。

## AI 译文缓存

每批翻译完整返回后，扩展会用 gzip 压缩译文，保存在当前浏览器配置的 IndexedDB 中。译文没有固定有效期，最多保留 10,000 批。每次命中都会更新使用顺序，缓存满后优先移除最久未使用的一批。长歌词可能分成多批。更改接口地址、模型、生成参数、提示词、语言或歌词内容都可能触发重新翻译。

「翻译引擎」页面显示已缓存的批次数和压缩后的译文大小，不含数据库索引等开销。「清除 AI 译文缓存」只删除译文，保留设置和密钥。普通歌词缓存和 AI 译文缓存可分别清除。

升级时沿用原扩展 ID 和浏览器配置，扩展会保留设置和密钥，并自动迁移旧版中尚未过期的译文。

## 同步官方更新

在仓库根目录使用 PowerShell 7.3 或更高版本。按上面的步骤克隆后，`origin` 指向这个 fork。首次同步前，将官方仓库添加为 `upstream`，已有该远端时跳过此步。

```powershell
git remote add upstream https://github.com/better-lyrics/better-lyrics.git
```

只获取并查看更新

```powershell
pwsh -NoProfile -File ./tooling/sync-upstream.ps1 -CheckOnly
```

合并更新并构建

```powershell
git switch ai-translation
pwsh -NoProfile -File ./tooling/sync-upstream.ps1
```

脚本要求工作区干净，使用 Git 2.38 以上的 `merge-tree` 预检。存在冲突时会在改动工作区前停止。合并成功后运行依赖安装、类型检查和多浏览器构建。脚本不会推送、重写历史或上传任何构建产物。构建失败时合并记录仍保留，修复后可单独执行 `npm run build`。

### 冲突处理

先确认当前分支为 `ai-translation`。如果自动合并预检报告冲突，可以手动合并。

```powershell
git fetch upstream master
git merge --no-edit upstream/master
git status
```

逐处比较冲突文件，解决后使用 `git add -- 文件路径` 和 `git merge --continue`。如果决定放弃这次尚未完成的合并，可在合并进行中执行 `git merge --abort`。随后重新安装依赖并构建。

### 渲染器依赖

本分支与上游使用相同的 `@braccato/core` 官方 npm 包。流式译文通过渲染器的增量更新接口显示，无需单独构建或安装本地补丁。
