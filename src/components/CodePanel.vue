<template>
  <div class="code-panel">
    <div class="code-header">
      <span class="code-title">{{ sourceLabel }}</span>
      <span class="code-info">
        {{ store.currentSnapshot.event }} &middot;
        {{ store.currentSnapshot.funcName }}
      </span>
    </div>

    <form class="code-workspace" @submit.prevent="onAnalyze">
      <div class="code-main">
        <textarea
          v-if="isEditing && !readonly"
          v-model="draftCode"
          class="code-editor"
          spellcheck="false"
          placeholder="在这里粘贴 C/C++ 代码，点击分析后生成可视化 trace"
        />

        <div v-else class="code-scroll">
          <table class="code-table">
            <tbody>
              <tr
                v-for="(line, i) in codeLines"
                :key="i"
                class="code-line"
                :class="{ highlighted: i + 1 === store.currentLine }"
              >
                <td class="line-num">{{ i + 1 }}</td>
                <td class="line-content">
                  <span class="line-text">{{ line }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="!readonly" class="code-actions">
        <span class="analysis-status" :class="{ error: Boolean(errorMessage) }">
          {{ errorMessage || statusMessage }}
        </span>
        <button
          v-if="!isEditing"
          class="secondary-btn"
          type="button"
          :disabled="isAnalyzing"
          @click="startEditing"
        >
          编辑代码
        </button>
        <button class="analyze-btn" type="submit" :disabled="isAnalyzing">
          {{ isAnalyzing ? '分析中...' : '分析代码' }}
        </button>
      </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { usePlayerStore } from '../stores/usePlayerStore'
import { analyzeCode } from '../services/traceApi'

defineProps<{ readonly?: boolean }>()

const store = usePlayerStore()
const draftCode = ref(store.code)
const isEditing = ref(true)
const isAnalyzing = ref(false)
const statusMessage = ref('当前仍可选择上方内置演示，也可以粘贴代码生成新的 trace。')
const errorMessage = ref('')

const codeLines = computed(() => {
  return store.currentCode.split('\n')
})

const sourceLabel = computed(() => {
  const sourcePath = store.currentSourcePath
  return sourcePath ? sourcePath.split(/[\\/]/).pop() || 'C/C++ 代码' : 'C/C++ 代码'
})

watch(() => store.code, code => {
  if (!isAnalyzing.value) {
    draftCode.value = code
    isEditing.value = false
  }
})

function startEditing() {
  draftCode.value = store.code
  isEditing.value = true
}

async function onAnalyze() {
  errorMessage.value = ''
  statusMessage.value = '正在编译并逐行追踪 C/C++ 用户函数...'
  isAnalyzing.value = true

  try {
    const trace = await analyzeCode(draftCode.value)
    store.loadTrace(trace)
    draftCode.value = trace.code
    isEditing.value = false
    statusMessage.value = `${trace.title || '分析完成'}，共 ${trace.trace.length} 步。`
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '分析失败。'
  } finally {
    isAnalyzing.value = false
  }
}
</script>

<style scoped>
.code-panel {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #1e1e1e;
  border: 1px solid #333;
  border-radius: 8px;
  overflow: hidden;
  font-family: 'Consolas', 'Courier New', monospace;
}

.code-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 12px;
  background: #2d2d2d;
  border-bottom: 1px solid #444;
  font-size: 12px;
}

.code-workspace {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: #181818;
  min-height: 0;
}

.code-main {
  flex: 1;
  min-height: 0;
  display: flex;
  background: #181818;
}

.code-editor {
  flex: 1;
  width: 100%;
  min-height: 150px;
  resize: vertical;
  border: 0;
  outline: none;
  padding: 10px 12px;
  background: #181818;
  color: #d4d4d4;
  font: 13px/1.45 'Consolas', 'Courier New', monospace;
  white-space: pre;
  tab-size: 4;
}

.code-editor::placeholder {
  color: #777;
}

.code-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  background: #242424;
  border-top: 1px solid #333;
}

.analysis-status {
  flex: 1;
  min-width: 0;
  color: #8fbde8;
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.analysis-status.error {
  color: #ff9b9b;
}

.analyze-btn {
  flex: 0 0 auto;
  padding: 5px 12px;
  border: 1px solid #4f7fa8;
  border-radius: 4px;
  background: #2d5879;
  color: #f3f8fc;
  cursor: pointer;
  font: 12px system-ui, 'Segoe UI', sans-serif;
}

.secondary-btn {
  flex: 0 0 auto;
  padding: 5px 12px;
  border: 1px solid #555;
  border-radius: 4px;
  background: #303030;
  color: #e6e6e6;
  cursor: pointer;
  font: 12px system-ui, 'Segoe UI', sans-serif;
}

.analyze-btn:hover:not(:disabled) {
  background: #35698f;
}

.secondary-btn:hover:not(:disabled) {
  background: #3a3a3a;
}

.analyze-btn:disabled,
.secondary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.code-title {
  color: #ccc;
  font-weight: bold;
}

.code-info {
  color: #888;
  font-size: 11px;
}

.code-scroll {
  flex: 1;
  overflow-y: auto;
  overflow-x: auto;
}

.code-table {
  width: 100%;
  border-collapse: collapse;
}

.code-line {
  transition: background 0.2s;
}

.code-line.highlighted {
  background: rgba(19, 127, 147, 0.24);
}

.code-line.highlighted .line-num {
  background: #137f93;
  color: #ffffff;
  font-weight: 800;
}

.code-line.highlighted .line-content {
  border-left: 3px solid #42b6c9;
  color: #f6fdff;
  font-weight: 700;
}

.line-num {
  width: 40px;
  text-align: right;
  padding: 1px 10px 1px 6px;
  color: #666;
  font-size: 12px;
  user-select: none;
  background: #252526;
  vertical-align: top;
}

.line-content {
  padding: 1px 12px;
  white-space: pre;
  font-size: 13px;
  color: #d4d4d4;
  border-left: 3px solid transparent;
}

.line-text {
  display: block;
}
</style>
