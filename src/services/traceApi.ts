import type { CodeTrace } from '../types/trace'

interface AnalyzeResponseError {
  error: string
}

export async function analyzeCode(code: string): Promise<CodeTrace> {
  const response = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })

  const payload = await response.json() as CodeTrace | AnalyzeResponseError
  if (!response.ok) {
    const message = 'error' in payload ? payload.error : '代码分析失败。'
    throw new Error(message)
  }

  return payload as CodeTrace
}
