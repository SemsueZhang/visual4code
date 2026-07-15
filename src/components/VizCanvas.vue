<template>
  <div ref="containerRef" class="viz-canvas-container">
    <svg ref="svgRef"></svg>
    <div class="viz-controls">
      <label class="object-picker" title="选择右侧优先可视化的对象">
        <span>对象</span>
        <select :value="store.selectedObjectName" @change="onObjectChange">
          <option value="">自动识别</option>
          <option v-for="name in objectOptions" :key="name" :value="name">
            {{ name }}
          </option>
        </select>
      </label>
      <button class="viz-btn" title="重置视图" @click="resetZoom">⟲ 重置视图</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onBeforeUnmount, onMounted } from 'vue'
import { useVizRenderer } from '../composables/useVizRenderer'
import { usePlayerStore } from '../stores/usePlayerStore'
import { collectVisualizableStackNames } from '../utils/traceSelection'

const containerRef = ref<HTMLDivElement | null>(null)
const svgRef = ref<SVGSVGElement | null>(null)
const store = usePlayerStore()

const { start, resetZoom, stop } = useVizRenderer(svgRef, containerRef)

const objectOptions = computed(() => {
  return collectVisualizableStackNames(store.trace.trace)
})

function onObjectChange(event: Event) {
  store.setSelectedObjectName((event.target as HTMLSelectElement).value)
}

onMounted(() => {
  start()
})

onBeforeUnmount(() => {
  stop()
})
</script>

<style scoped>
.viz-canvas-container {
  position: relative;
  width: 100%;
  height: 100%;
  background: #fbfdfe;
  border: 4px solid #dfecef;
  border-radius: 34px;
  overflow: hidden;
}

.viz-canvas-container svg {
  display: block;
  width: 100%;
  height: 100%;
}

.viz-controls {
  position: absolute;
  top: 16px;
  right: 18px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.object-picker {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  background: rgba(255, 255, 255, 0.86);
  border: 1px solid #d9e8eb;
  border-radius: 999px;
  color: #2c3a42;
  font: 12px system-ui, 'Segoe UI', sans-serif;
  backdrop-filter: blur(8px);
}

.object-picker span {
  color: #6d7f87;
  font-weight: 700;
}

.object-picker select {
  max-width: 150px;
  border: 0;
  outline: none;
  background: transparent;
  color: #2c3a42;
  font: inherit;
  cursor: pointer;
}

.viz-btn {
  padding: 6px 12px;
  font-size: 12px;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid #d9e8eb;
  border-radius: 999px;
  cursor: pointer;
  color: #2c3a42;
  transition: all 0.15s;
  backdrop-filter: blur(8px);
}

.viz-btn:hover {
  background: #ffffff;
  border-color: #bcd5dc;
}
</style>
