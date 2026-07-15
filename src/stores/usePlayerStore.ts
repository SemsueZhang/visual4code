import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { CodeTrace, TraceStep } from '../types/trace'
import linkedListTrace from '../data/linked-list.json'

const EMPTY_SNAPSHOT: TraceStep = {
  line: 1,
  event: 'step_line',
  funcName: 'main',
  stack: {},
  heap: {},
  stdout: '',
}

export const usePlayerStore = defineStore('player', () => {
  // ===== 状态 =====

  /** 当前加载的 trace 数据 */
  const trace = ref<CodeTrace>(linkedListTrace as CodeTrace)

  /** 用于触发 trace 切换监听的键 */
  const traceKey = ref(0)

  /** 当前步骤索引 (0-based) */
  const currentStep = ref(0)

  /** 当前用户指定可视化的对象名；空字符串表示自动识别 */
  const selectedObjectName = ref('')

  /** 是否正在自动播放 */
  const isPlaying = ref(false)

  /** 自动播放速度 (ms/步) */
  const speed = ref(1200)

  /** 自动播放计时器 id */
  let playTimer: ReturnType<typeof setInterval> | null = null

  // ===== 计算属性 =====

  /** 总步数 */
  const totalSteps = computed(() => trace.value.trace.length)

  /** 当前步骤的快照 */
  const currentSnapshot = computed<TraceStep>(() => {
    return trace.value.trace[currentStep.value] ?? EMPTY_SNAPSHOT
  })

  /** 源代码 */
  const code = computed(() => trace.value.code)

  /** 当前步骤所在的源文件路径（项目 trace 可用） */
  const currentSourcePath = computed(() => currentSnapshot.value.sourcePath)

  /** 当前步骤应显示的源码；缺失时保持旧版 code 字段兼容 */
  const currentCode = computed(() => {
    const sourcePath = currentSourcePath.value
    return sourcePath ? trace.value.sources?.[sourcePath] ?? trace.value.code : trace.value.code
  })

  /** 当前行号 */
  const currentLine = computed(() => currentSnapshot.value.line)

  /** 是否有上一步 */
  const hasPrev = computed(() => currentStep.value > 0)

  /** 是否有下一步 */
  const hasNext = computed(() => currentStep.value < totalSteps.value - 1)

  /** 进度百分比 */
  const progress = computed(() =>
    totalSteps.value > 1
      ? Math.round((currentStep.value / (totalSteps.value - 1)) * 100)
      : 0
  )

  // ===== 操作 =====

  /** 下一步 */
  function nextStep() {
    if (hasNext.value) {
      currentStep.value++
    }
  }

  /** 上一步 */
  function prevStep() {
    if (hasPrev.value) {
      currentStep.value--
    }
  }

  /** 跳转到指定步骤 */
  function jumpTo(step: number) {
    if (step >= 0 && step < totalSteps.value) {
      currentStep.value = step
    }
  }

  /** 开始自动播放 */
  function play() {
    if (isPlaying.value) return
    if (!hasNext.value) {
      // 如果已在最后，从头开始
      jumpTo(0)
    }
    isPlaying.value = true
    playTimer = setInterval(() => {
      if (hasNext.value) {
        nextStep()
      } else {
        pause()
      }
    }, speed.value)
  }

  /** 暂停自动播放 */
  function pause() {
    isPlaying.value = false
    if (playTimer !== null) {
      clearInterval(playTimer)
      playTimer = null
    }
  }

  /** 切换播放/暂停 */
  function togglePlay() {
    if (isPlaying.value) {
      pause()
    } else {
      play()
    }
  }

  /** 重置到开头 */
  function reset() {
    pause()
    currentStep.value = 0
  }

  /** 更新速度 */
  function setSpeed(ms: number) {
    speed.value = ms
    if (isPlaying.value) {
      // 重启定时器
      pause()
      play()
    }
  }

  /** 加载新的 trace 数据 */
  function loadTrace(newTrace: CodeTrace) {
    pause()
    trace.value = newTrace
    currentStep.value = 0
    selectedObjectName.value = ''
    traceKey.value++
  }

  /** 设置右侧画布优先可视化的对象 */
  function setSelectedObjectName(name: string) {
    selectedObjectName.value = name
    traceKey.value++
  }

  return {
    // 状态
    trace,
    traceKey,
    currentStep,
    selectedObjectName,
    isPlaying,
    speed,
    // 计算属性
    totalSteps,
    currentSnapshot,
    code,
    currentCode,
    currentSourcePath,
    currentLine,
    hasPrev,
    hasNext,
    progress,
    // 操作
    nextStep,
    prevStep,
    jumpTo,
    play,
    pause,
    togglePlay,
    reset,
    setSpeed,
    loadTrace,
    setSelectedObjectName,
  }
})
