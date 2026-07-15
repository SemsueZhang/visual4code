import type { CVariable, TraceStep } from '../types/trace'

const VISUALIZABLE_STACK_KINDS = new Set<CVariable['kind']>(['array', 'struct', 'pointer'])

export interface StackEntry {
  name: string
  value: CVariable
}

export function stackBaseName(name: string) {
  return name.split('.').pop() || name
}

export function stackDisplayName(name: string): string | null {
  const shortName = name.startsWith('main.') ? name.slice(5) : name
  return shortName.includes('.') ? null : shortName
}

export function isVisualizableStackValue(value: CVariable) {
  return VISUALIZABLE_STACK_KINDS.has(value.kind)
}

export function collectVisualizableStackNames(trace: TraceStep[] = []) {
  const names = new Set<string>()

  for (const step of trace) {
    for (const [name, value] of Object.entries(step.stack || {})) {
      const displayName = stackDisplayName(name)
      if (displayName && isVisualizableStackValue(value)) {
        names.add(displayName)
      }
    }
  }

  return [...names].sort((a, b) => a.localeCompare(b))
}

export function findStackEntryByDisplayName(
  stack: Record<string, CVariable>,
  preferredName?: string
): StackEntry | null {
  if (!preferredName) return null

  const exact = stack[preferredName]
  if (exact) return { name: preferredName, value: exact }

  if (!preferredName.includes('.')) {
    const mainName = `main.${preferredName}`
    if (stack[mainName]) return { name: mainName, value: stack[mainName] }
  }

  const displayMatch = Object.entries(stack)
    .find(([name]) => stackDisplayName(name) === preferredName)
  if (displayMatch) return { name: displayMatch[0], value: displayMatch[1] }

  const baseMatch = Object.entries(stack)
    .find(([name]) => stackBaseName(name) === preferredName)
  return baseMatch ? { name: baseMatch[0], value: baseMatch[1] } : null
}
