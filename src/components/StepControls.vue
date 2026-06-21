<template>
  <div class="step-controls">
    <div class="controls-main">
      <button
        class="ctrl-btn"
        :disabled="!store.hasPrev"
        title="上一步 (←)"
        @click="store.prevStep()"
      >
        ⏮ 上一步
      </button>

      <button
        class="ctrl-btn play-btn"
        :class="{ playing: store.isPlaying }"
        :title="store.isPlaying ? '暂停' : '自动播放'"
        @click="store.togglePlay()"
      >
        {{ store.isPlaying ? '⏸ 暂停' : '▶ 自动播放' }}
      </button>

      <button
        class="ctrl-btn"
        :disabled="!store.hasNext"
        title="下一步 (→)"
        @click="store.nextStep()"
      >
        下一步 ⏭
      </button>

      <button
        class="ctrl-btn"
        :disabled="store.currentStep === 0"
        title="重置到开头"
        @click="store.reset()"
      >
        ⏹ 重置
      </button>
    </div>

    <div class="controls-slider">
      <span class="step-indicator">
        步 {{ store.currentStep + 1 }} / {{ store.totalSteps }}
      </span>
      <input
        type="range"
        class="step-slider"
        :min="0"
        :max="Math.max(0, store.totalSteps - 1)"
        :value="store.currentStep"
        @input="onSliderInput"
      />
      <span class="speed-control">
        速度
        <input
          type="range"
          class="speed-slider"
          min="200"
          max="3000"
          step="100"
          :value="store.speed"
          @input="onSpeedInput"
        />
        <span class="speed-label">{{ store.speed }}ms</span>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { usePlayerStore } from '../stores/usePlayerStore'

const store = usePlayerStore()

function onSliderInput(e: Event) {
  const target = e.target as HTMLInputElement
  store.jumpTo(Number(target.value))
}

function onSpeedInput(e: Event) {
  const target = e.target as HTMLInputElement
  store.setSpeed(Number(target.value))
}
</script>

<style scoped>
.step-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: #f8f9fa;
  border-top: 1px solid #dee2e6;
}

.controls-main {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
}

.ctrl-btn {
  padding: 6px 16px;
  font-size: 13px;
  border: 1px solid #ccc;
  border-radius: 6px;
  background: #ffffff;
  cursor: pointer;
  color: #333;
  transition: all 0.15s;
  font-family: inherit;
}

.ctrl-btn:hover:not(:disabled) {
  background: #e9ecef;
  border-color: #adb5bd;
}

.ctrl-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ctrl-btn.play-btn {
  background: #e8f4f8;
  border-color: #74b9ff;
  color: #2980b9;
  font-weight: 600;
}

.ctrl-btn.play-btn.playing {
  background: #ffeaa7;
  border-color: #fdcb6e;
  color: #d68910;
}

.controls-slider {
  display: flex;
  align-items: center;
  gap: 12px;
  justify-content: center;
}

.step-indicator {
  font-size: 12px;
  color: #666;
  min-width: 80px;
  text-align: center;
  font-family: monospace;
}

.step-slider {
  flex: 1;
  max-width: 400px;
  height: 4px;
  cursor: pointer;
  accent-color: #2980b9;
}

.speed-control {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #888;
}

.speed-slider {
  width: 60px;
  height: 4px;
  cursor: pointer;
  accent-color: #2980b9;
}

.speed-label {
  font-family: monospace;
  min-width: 40px;
}
</style>
