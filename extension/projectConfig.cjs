const path = require('path')

function expandWorkspaceFolder(value, workspaceRoot) {
  return String(value || '').replace(/\$\{workspaceFolder\}/g, workspaceRoot)
}

function resolveProjectConfiguration(raw, workspaceRoot) {
  const buildCommand = String(raw.buildCommand || 'make').trim()
  const workingDirectory = path.resolve(expandWorkspaceFolder(
    raw.workingDirectory || '${workspaceFolder}',
    workspaceRoot
  ))
  const executableValue = String(raw.executable || '').trim()
  const executable = executableValue
    ? path.resolve(workingDirectory, expandWorkspaceFolder(executableValue, workspaceRoot))
    : ''
  const args = Array.isArray(raw.arguments)
    ? raw.arguments.map(arg => expandWorkspaceFolder(String(arg), workspaceRoot))
    : []

  return { buildCommand, workingDirectory, executable, args }
}

module.exports = { expandWorkspaceFolder, resolveProjectConfiguration }
