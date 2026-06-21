const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const vscode = require('vscode')

let panel
let activeEditor
let activeDecoration

function activate(context) {
  const analyzeCommand = vscode.commands.registerCommand('visual4code.analyzeCurrentFile', async () => {
    const editor = vscode.window.activeTextEditor
    if (!editor) {
      vscode.window.showWarningMessage('请先打开一个 C/C++ 文件。')
      return
    }

    activeEditor = editor
    panel = panel || createPanel(context)
    panel.reveal(vscode.ViewColumn.Beside)
    await analyzeEditor(editor)
  })

  context.subscriptions.push(analyzeCommand)
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    if (editor) activeEditor = editor
  }))
}

function createPanel(context) {
  const webviewPanel = vscode.window.createWebviewPanel(
    'visual4code',
    'Visual for Code',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.file(path.join(context.extensionPath, 'dist')),
      ],
      retainContextWhenHidden: true,
    },
  )

  webviewPanel.webview.html = getWebviewHtml(context, webviewPanel.webview)
  webviewPanel.webview.onDidReceiveMessage(async message => {
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') {
      if (activeEditor) await analyzeEditor(activeEditor)
    }
    if (message.type === 'requestAnalyze') {
      const editor = vscode.window.activeTextEditor || activeEditor
      if (editor) await analyzeEditor(editor)
    }
    if (message.type === 'stepChanged') {
      highlightLine(Number(message.line || 0))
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
  html = html.replace('</head>', `${csp}${bootstrap}</head>`)
  return html
}

async function analyzeEditor(editor) {
  try {
    if (!panel) return
    panel.webview.postMessage({ type: 'status', text: '正在分析当前 VS Code 文件...' })
    const code = editor.document.getText()
    const serverPath = path.join(__dirname, '..', 'server.mjs')
    const { analyzeCode } = await import(pathToFileURL(serverPath).href)
    const trace = await analyzeCode(code)
    panel.webview.postMessage({ type: 'loadTrace', trace })
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    panel?.webview.postMessage({ type: 'error', text })
    vscode.window.showErrorMessage(`Visual for Code 分析失败：${text}`)
  }
}

function highlightLine(line) {
  clearHighlight()
  const editor = activeEditor || vscode.window.activeTextEditor
  if (!editor || !line || line < 1) return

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
