const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const vscode = require('vscode')
const { resolveProjectConfiguration } = require('./projectConfig.cjs')
const { runProjectBuild } = require('./projectBuild.cjs')

let panel
let activeEditor
let activeDecoration
let outputChannel
let activeAnalysisMode = 'snippet'
let analysisInProgress = false
let highlightRequest = 0

function activate(context) {
  outputChannel = vscode.window.createOutputChannel('Visual4Code')
  const analyzeCurrentFile = vscode.commands.registerCommand('visual4code.analyzeCurrentFile', async () => {
    const editor = requireActiveEditor()
    if (!editor) return
    activeAnalysisMode = 'snippet'
    await revealPanel(context)
    await analyzeSnippet(editor)
  })
  const analyzeProject = vscode.commands.registerCommand('visual4code.analyzeProject', async () => {
    const editor = requireActiveEditor()
    if (!editor) return
    activeAnalysisMode = 'project'
    await revealPanel(context)
    await analyzeWorkspaceProject(editor)
  })

  context.subscriptions.push(analyzeCurrentFile, analyzeProject, outputChannel)
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    if (editor) activeEditor = editor
  }))
}

function requireActiveEditor() {
  const editor = vscode.window.activeTextEditor
  if (!editor) {
    vscode.window.showWarningMessage('请先打开一个 C/C++ 文件。')
    return undefined
  }
  activeEditor = editor
  return editor
}

async function revealPanel(context) {
  panel = panel || createPanel(context)
  panel.reveal(vscode.ViewColumn.Beside)
}

function createPanel(context) {
  const webviewPanel = vscode.window.createWebviewPanel(
    'visual4code',
    'Visual for Code',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'dist'))],
      retainContextWhenHidden: true,
    },
  )

  webviewPanel.webview.html = getWebviewHtml(context, webviewPanel.webview)
  webviewPanel.webview.onDidReceiveMessage(async message => {
    if (!message || typeof message !== 'object') return
    if (message.type === 'requestAnalyze') {
      const editor = requireActiveEditor()
      if (!editor) return
      if (activeAnalysisMode === 'project') await analyzeWorkspaceProject(editor)
      else await analyzeSnippet(editor)
    }
    if (message.type === 'stepChanged') {
      await highlightLocation(message.sourcePath, Number(message.line || 0))
    }
  })
  webviewPanel.onDidDispose(() => {
    panel = undefined
    clearHighlight()
  })

  return webviewPanel
}

function getWebviewHtml(context, webview) {
  const distDir = path.join(context.extensionPath, 'dist')
  const indexPath = path.join(distDir, 'index.html')
  let html = fs.readFileSync(indexPath, 'utf8')

  html = html.replace(/(src|href)="\/([^"]+)"/g, (_match, attr, assetPath) => {
    const assetUri = webview.asWebviewUri(vscode.Uri.file(path.join(distDir, assetPath)))
    return `${attr}="${assetUri}"`
  })

  const cspSource = webview.cspSource
  const bootstrap = `
    <script>
      window.__VISUAL4CODE_VSCODE__ = true;
      window.__VISUAL4CODE_API__ = acquireVsCodeApi();
    </script>
  `
  const csp = `
    <meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src ${cspSource} data:; style-src ${cspSource} 'unsafe-inline'; script-src ${cspSource} 'unsafe-inline'; font-src ${cspSource};">
  `
  return html.replace('</head>', `${csp}${bootstrap}</head>`)
}

async function analyzeSnippet(editor) {
  if (analysisInProgress || !panel) return
  analysisInProgress = true
  try {
    panel.webview.postMessage({ type: 'status', text: '正在分析当前 VS Code 文件...' })
    const serverPath = path.join(__dirname, '..', 'server.mjs')
    const { analyzeCode } = await import(pathToFileURL(serverPath).href)
    const trace = await analyzeCode(editor.document.getText())
    trace.mode = 'snippet'
    panel.webview.postMessage({ type: 'loadTrace', trace })
  } catch (error) {
    reportAnalysisError(error)
  } finally {
    analysisInProgress = false
  }
}

async function analyzeWorkspaceProject(editor) {
  if (analysisInProgress || !panel) return
  if (!vscode.workspace.isTrusted) {
    const action = await vscode.window.showWarningMessage(
      'Visual4Code 需要运行 Makefile 和项目可执行文件。请先信任此工作区。',
      '管理工作区信任'
    )
    if (action) await vscode.commands.executeCommand('workbench.trust.manage')
    return
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri)
  if (!workspaceFolder) {
    reportAnalysisError(new Error('当前文件不属于已打开的工作区，无法定位项目根目录。'))
    return
  }

  const configuration = vscode.workspace.getConfiguration('visual4code.project', workspaceFolder.uri)
  const project = resolveProjectConfiguration({
    buildCommand: configuration.get('buildCommand'),
    workingDirectory: configuration.get('workingDirectory'),
    executable: configuration.get('executable'),
    arguments: configuration.get('arguments'),
  }, workspaceFolder.uri.fsPath)
  if (!project.executable) {
    const action = await vscode.window.showErrorMessage(
      '请设置 visual4code.project.executable 为 Make 构建生成的可执行文件。',
      '打开设置'
    )
    if (action) await vscode.commands.executeCommand('workbench.action.openSettings', 'visual4code.project')
    return
  }
  if (!project.buildCommand) {
    reportAnalysisError(new Error('visual4code.project.buildCommand 不能为空。'))
    return
  }
  if (!fs.existsSync(project.workingDirectory)) {
    reportAnalysisError(new Error(`项目构建目录不存在：${project.workingDirectory}`))
    return
  }

  analysisInProgress = true
  try {
    outputChannel.clear()
    outputChannel.show(true)
    outputChannel.appendLine(`$ ${project.buildCommand}`)
    panel.webview.postMessage({ type: 'status', text: '正在构建项目...' })
    await runProjectBuild(project.buildCommand, project.workingDirectory, {
      onOutput: text => outputChannel.append(text),
    })
    if (!fs.existsSync(project.executable)) {
      throw new Error(`构建完成但未找到配置的可执行文件：${project.executable}`)
    }

    panel.webview.postMessage({ type: 'status', text: '正在通过 GDB 追踪项目执行...' })
    const serverPath = path.join(__dirname, '..', 'server.mjs')
    const { analyzeProject } = await import(pathToFileURL(serverPath).href)
    const trace = await analyzeProject({
      workspaceRoot: workspaceFolder.uri.fsPath,
      executablePath: project.executable,
      args: project.args,
    })
    attachProjectSources(trace, workspaceFolder.uri.fsPath, editor.document.getText())
    panel.webview.postMessage({ type: 'loadTrace', trace })
  } catch (error) {
    reportAnalysisError(error)
  } finally {
    analysisInProgress = false
  }
}

function attachProjectSources(trace, workspaceRoot, fallbackCode) {
  const sources = {}
  const sourcePaths = [...new Set(trace.trace.map(step => step.sourcePath).filter(Boolean))]
    .filter(sourcePath => isPathWithin(workspaceRoot, sourcePath))
  for (const sourcePath of sourcePaths) {
    try {
      sources[sourcePath] = fs.readFileSync(sourcePath, 'utf8')
    } catch {
      // A source file may disappear after the program was built; keep its trace step usable.
    }
  }
  trace.sources = sources
  trace.code = sources[sourcePaths[0]] || fallbackCode
}

function isPathWithin(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function reportAnalysisError(error) {
  const text = error instanceof Error ? error.message : String(error)
  panel?.webview.postMessage({ type: 'error', text })
  vscode.window.showErrorMessage(`Visual for Code 分析失败：${text}`)
}

async function highlightLocation(sourcePath, line) {
  const request = ++highlightRequest
  clearHighlight()
  if (!line || line < 1) return

  let editor = activeEditor || vscode.window.activeTextEditor
  if (sourcePath && fs.existsSync(sourcePath)) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(sourcePath))
    if (request !== highlightRequest) return
    editor = await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true })
    if (request !== highlightRequest) return
  }
  if (!editor) return

  activeEditor = editor
  activeDecoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  })

  const range = new vscode.Range(line - 1, 0, line - 1, 0)
  editor.setDecorations(activeDecoration, [range])
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport)
}

function clearHighlight() {
  if (activeDecoration) {
    activeDecoration.dispose()
    activeDecoration = undefined
  }
}

function deactivate() {
  clearHighlight()
}

module.exports = { activate, deactivate }
