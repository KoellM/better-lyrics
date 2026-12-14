#Requires -Version 7.3
param([switch] $CheckOnly)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $source = $null
    foreach ($remote in @('upstream', 'origin')) {
        if ($remote -notin @(git remote)) { continue }
        $url = git remote get-url $remote
        if ($url -match '^(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)better-lyrics/better-lyrics(?:\.git)?/?$') {
            $source = $remote
            break
        }
    }
    if (!$source) { throw '请将 Better Lyrics 官方仓库设置为 upstream 远端。' }

    git fetch --no-tags $source master
    $tip = git rev-parse FETCH_HEAD
    $count = git rev-list --count "HEAD..$tip"
    if ($count -eq '0') {
        Write-Output "当前分支已包含 $source/master 的全部提交。"
        return
    }
    Write-Output "官方分支有 $count 个新提交。"
    git log --oneline --max-count=12 "HEAD..$tip"
    if ($CheckOnly) { return }

    $branch = git branch --show-current
    if (!$branch -or $branch -in @('master', 'main')) { throw '请先切换到自用功能分支。' }
    if (git status --porcelain) { throw '工作区有未提交的修改，请先保存这些修改。' }

    # Check for conflicts in memory before changing the working tree.
    $PSNativeCommandUseErrorActionPreference = $false
    $preview = git merge-tree --write-tree --name-only HEAD $tip
    $code = $LASTEXITCODE
    $PSNativeCommandUseErrorActionPreference = $true
    if ($code -ne 0) {
        $preview | Select-Object -Skip 1
        throw '无法自动合并，工作区未改动。请参阅 AI-TRANSLATION.md 的冲突处理步骤。'
    }
    git merge --no-edit $tip
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw '已合并，安装依赖失败。' }
    npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw '已合并，类型检查失败。' }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw '已合并，构建失败。' }
    Write-Output '同步与构建完成。请重新加载扩展并刷新 YouTube Music。'
} finally {
    Pop-Location
}
