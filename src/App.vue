<template>
  <div class="app-layout">
    <header class="app-header">
      <h1 class="app-title">Visual for Code</h1>
      <div v-if="!isVsCodeMode" class="demo-selector">
        <label for="demo-select">选择演示：</label>
        <select id="demo-select" :value="currentDemo" @change="onDemoChange">
          <option v-for="d in demos" :key="d.key" :value="d.key">{{ d.label }}</option>
        </select>
      </div>
      <div v-else class="vscode-actions">
        <button class="analyze-current-btn" @click="requestAnalysis">
          {{ isProjectTrace ? '重新分析项目' : '分析当前文件' }}
        </button>
        <span class="vscode-status">{{ vscodeStatus }}</span>
      </div>
    </header>

    <div class="app-body" :class="{ 'vscode-body': isVsCodeMode }">
      <div class="panel-left">
        <CodePanel :readonly="isVsCodeMode" />
      </div>
      <div class="panel-right">
        <VizCanvas />
      </div>
    </div>

    <StepControls />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CodePanel from './components/CodePanel.vue'
import VizCanvas from './components/VizCanvas.vue'
import StepControls from './components/StepControls.vue'
import { usePlayerStore } from './stores/usePlayerStore'
import type { CodeTrace } from './types/trace'

import linkedListTrace from './data/linked-list.json'
import doublyLinkedListTrace from './data/doubly-linked-list.json'
import arrayTrace from './data/array.json'
import binaryTreeTrace from './data/binary-tree.json'
import binarySearchTreeTrace from './data/binary-search-tree.json'
import graphTrace from './data/graph.json'
import matrixTrace from './data/matrix.json'
import stackTrace from './data/stack.json'
import queueTrace from './data/queue.json'
import hashTableTrace from './data/hash-table.json'
import heapTrace from './data/heap.json'

const store = usePlayerStore()

declare global {
  interface Window {
    __VISUAL4CODE_VSCODE__?: boolean
    __VISUAL4CODE_API__?: {
      postMessage(message: unknown): void
    }
  }
}

const isVsCodeMode = Boolean(window.__VISUAL4CODE_VSCODE__)
const vscodeStatus = ref('等待分析当前 VS Code 文件')
const isProjectTrace = computed(() => store.trace.mode === 'project')

interface DemoItem {
  key: string
  label: string
  data: CodeTrace
}

const demos: DemoItem[] = [
  { key: 'linked-list', label: '单向链表', data: linkedListTrace as unknown as CodeTrace },
  { key: 'doubly-linked-list', label: '双向链表', data: doublyLinkedListTrace as unknown as CodeTrace },
  { key: 'array', label: '数组', data: arrayTrace as unknown as CodeTrace },
  { key: 'binary-tree', label: '二叉树', data: binaryTreeTrace as unknown as CodeTrace },
  { key: 'binary-search-tree', label: '二叉搜索树', data: binarySearchTreeTrace as unknown as CodeTrace },
  { key: 'graph', label: '图（邻接表）', data: graphTrace as unknown as CodeTrace },
  { key: 'matrix', label: '邻接矩阵', data: matrixTrace as unknown as CodeTrace },
  { key: 'stack', label: '栈', data: stackTrace as unknown as CodeTrace },
  { key: 'queue', label: '队列', data: queueTrace as unknown as CodeTrace },
  { key: 'hash-table', label: '哈希表', data: hashTableTrace as unknown as CodeTrace },
  { key: 'heap', label: '堆 (Min-Heap)', data: heapTrace as unknown as CodeTrace },
]

const currentDemo = ref('linked-list')

function onDemoChange(e: Event) {
  const key = (e.target as HTMLSelectElement).value
  currentDemo.value = key
  const demo = demos.find(d => d.key === key)
  if (demo) {
    store.loadTrace(demo.data)
  }
}

function postToVsCode(message: unknown) {
  window.__VISUAL4CODE_API__?.postMessage(message)
}

function requestAnalysis() {
  vscodeStatus.value = isProjectTrace.value
    ? '正在请求 VS Code 重新构建并分析项目...'
    : '正在请求 VS Code 分析当前文件...'
  postToVsCode({ type: 'requestAnalyze' })
}

function handleVsCodeMessage(event: MessageEvent) {
  const message = event.data
  if (!message || typeof message !== 'object') return

  if (message.type === 'loadTrace' && message.trace) {
    store.loadTrace(message.trace)
    vscodeStatus.value = `${message.trace.title || '分析完成'}，共 ${message.trace.trace?.length || 0} 步`
    postToVsCode({
      type: 'stepChanged',
      sourcePath: store.currentSourcePath,
      line: store.currentLine,
      step: store.currentStep,
    })
  }

  if (message.type === 'status') {
    vscodeStatus.value = String(message.text || '')
  }

  if (message.type === 'error') {
    vscodeStatus.value = String(message.text || '分析失败')
  }
}

onMounted(() => {
  if (!isVsCodeMode) return
  window.addEventListener('message', handleVsCodeMessage)
  postToVsCode({ type: 'ready' })
})

onBeforeUnmount(() => {
  if (!isVsCodeMode) return
  window.removeEventListener('message', handleVsCodeMessage)
})

watch(() => [store.currentSourcePath, store.currentLine] as const, ([sourcePath, line]) => {
  if (!isVsCodeMode) return
  postToVsCode({ type: 'stepChanged', sourcePath, line, step: store.currentStep })
})
</script>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #f5f5f5;
  overflow: hidden;
  align-items: stretch;
  text-align: left;
}

.app-header {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 20px;
  background: #2c3e50;
  color: #ecf0f1;
  flex-shrink: 0;
}

.app-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.5px;
  white-space: nowrap;
}

.demo-selector {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #bdc3c7;
}

.demo-selector select {
  padding: 4px 8px;
  font-size: 13px;
  border: 1px solid #5d6d7e;
  border-radius: 4px;
  background: #34495e;
  color: #ecf0f1;
  cursor: pointer;
  outline: none;
  font-family: inherit;
  max-width: 200px;
}

.demo-selector select:hover {
  border-color: #85c1e9;
}

.demo-selector select:focus {
  border-color: #3498db;
  box-shadow: 0 0 0 2px rgba(52, 152, 219, 0.3);
}

.vscode-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.analyze-current-btn {
  padding: 5px 12px;
  border: 1px solid #5d6d7e;
  border-radius: 4px;
  background: #34495e;
  color: #ecf0f1;
  cursor: pointer;
  font: 13px system-ui, 'Segoe UI', sans-serif;
}

.analyze-current-btn:hover {
  border-color: #85c1e9;
  background: #3c566f;
}

.vscode-status {
  min-width: 0;
  color: #bdc3c7;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-body {
  flex: 1;
  display: flex;
  gap: 8px;
  padding: 8px;
  min-height: 0;
}

.panel-left {
  flex: 0 0 42%;
  min-width: 320px;
  overflow: hidden;
}

.panel-right {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

</style>
