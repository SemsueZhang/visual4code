const { spawn } = require('child_process')

function runProjectBuild(command, cwd, { timeoutMs = 120000, onOutput = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true })
    let stdout = ''
    let stderr = ''
    let finished = false
    const settle = (callback, value) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      callback(value)
    }
    const timeout = setTimeout(() => {
      child.kill()
      settle(reject, new Error(`项目构建超时（${Math.round(timeoutMs / 1000)} 秒）。`))
    }, timeoutMs)

    child.stdout?.on('data', chunk => {
      const text = chunk.toString('utf8')
      stdout += text
      onOutput(text)
    })
    child.stderr?.on('data', chunk => {
      const text = chunk.toString('utf8')
      stderr += text
      onOutput(text)
    })
    child.on('error', error => settle(reject, error))
    child.on('close', code => {
      if (code === 0) settle(resolve, { stdout, stderr })
      else settle(reject, new Error(`项目构建失败：${stderr || stdout || `退出码 ${code}`}`))
    })
  })
}

module.exports = { runProjectBuild }
