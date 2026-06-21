// @ts-nocheck
/**
 * useLinkedList — D3 链表渲染器
 *
 * 职责：
 * 1. 从 Pinia store 读取当前步骤的 stack + heap
 * 2. 解析指针链确定节点顺序
 * 3. 用 D3 的 enter/update/exit 模式渲染 SVG
 */

import { watch, type Ref } from 'vue'
import { select, type Selection } from 'd3-selection'
import { transition, type Transition } from 'd3-transition'
import { zoom, zoomIdentity, type ZoomBehavior } from 'd3-zoom'
import { scaleOrdinal } from 'd3-scale'
import { usePlayerStore } from '../stores/usePlayerStore'
import type { CVariable, CPointer, HeapObject, CNull } from '../types/trace'

// ===== 布局常量 =====

const NODE_WIDTH = 90
const NODE_HEIGHT = 50
const NODE_GAP = 140
const HEADER_HEIGHT = 60
const FONT_SIZE = 16
const TRANSITION_DURATION = 400

// 颜色
const COLORS = {
  nodeFill: '#e8f4f8',
  nodeStroke: '#2980b9',
  nodeValueFill: '#f0f9ff',
  nullFill: '#fce4e4',
  nullStroke: '#e74c3c',
  arrowColor: '#7f8c8d',
  headLabel: '#e74c3c',
  frameBg: '#f8f9fa',
  frameStroke: '#dee2e6',
}

// ===== 工具函数 =====

/** 判断变量是否为 CNull */
function isNull(v: CVariable): v is CNull {
  return v.kind === 'NULL'
}

/** 判断变量是否为 CPointer */
function isPointer(v: CVariable): v is CPointer {
  return v.kind === 'pointer'
}

/** 从 stack 中找到头指针变量名 */
function findHeadPointer(
  stack: Record<string, CVariable>
): { name: string; pointer: CPointer } | null {
  // 优先找 head
  if (stack['head'] && isPointer(stack['head'])) {
    return { name: 'head', pointer: stack['head'] as CPointer }
  }
  // 找其他指向 T_Node 的指针
  for (const [name, v] of Object.entries(stack)) {
    if (isPointer(v) && v.targetType === 'T_Node') {
      return { name, pointer: v }
    }
  }
  return null
}

/** 解析链表：从头指针开始遍历 next 链 */
function resolveLinkedList(
  headPtr: CPointer,
  heap: Record<number, HeapObject>
): Array<{ id: number; obj: HeapObject }> {
  const nodes: Array<{ id: number; obj: HeapObject }> = []
  if (headPtr.targetId === null) return nodes

  const visited = new Set<number>()
  let currentId: number | null = headPtr.targetId

  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId)
    const obj = heap[currentId]
    if (!obj) break

    nodes.push({ id: currentId, obj })

    // 找 next 字段
    const nextField = obj.fields.find((f) => f.name === 'next')
    if (!nextField) break

    if (isNull(nextField.value)) {
      currentId = null
    } else if (isPointer(nextField.value)) {
      currentId = nextField.value.targetId
    } else {
      break
    }
  }

  return nodes
}

/** 从 heap 对象中提取 value 字段的显示值 */
function getNodeValue(obj: HeapObject): string {
  const valueField = obj.fields.find((f) => f.name === 'value' || f.name === 'val')
  if (!valueField) return '?'

  const v = valueField.value
  switch (v.kind) {
    case 'int':
      return String(v.value)
    case 'float':
      return String(v.value)
    case 'char':
      return `'${v.value}'`
    case 'bool':
      return v.value ? 'true' : 'false'
    default:
      return '?'
  }
}

/** 创建箭头标记 (marker) */
function createArrowMarker(svg: Selection<SVGSVGElement, unknown, null, undefined>) {
  const defs = svg.select('defs')
  if (defs.empty()) {
    svg.append('defs')
  }

  const marker = svg.select('defs')
    .selectAll<SVGMarkerElement, unknown>('#arrowhead')
    .data([null])

  marker.join(
    (enter) =>
      enter
        .append('marker')
        .attr('id', 'arrowhead')
        .attr('viewBox', '0 0 10 10')
        .attr('refX', 88)
        .attr('refY', 5)
        .attr('markerWidth', 8)
        .attr('markerHeight', 8)
        .attr('orient', 'auto')
        .append('path')
        .attr('d', 'M 0 0 L 10 5 L 0 10 z')
        .attr('fill', COLORS.arrowColor),
    (update) => update,
    (exit) => exit.remove()
  )
}

// ===== 主渲染器 =====

export function useLinkedList(
  svgRef: Ref<SVGSVGElement | null>,
  containerRef: Ref<HTMLDivElement | null>
) {
  const store = usePlayerStore()

  let svg: Selection<SVGSVGElement, unknown, null, undefined> | null = null
  let zoomBehavior: ZoomBehavior<SVGSVGElement, unknown> | null = null
  let container: Selection<HTMLDivElement, unknown, null, undefined> | null = null

  /** 初始化 D3 画布 */
  function initCanvas() {
    if (!svgRef.value || !containerRef.value) return

    svg = select(svgRef.value)
    svg.selectAll('*').remove()

    // 设置基础尺寸
    const rect = containerRef.value.getBoundingClientRect()
    svg.attr('width', rect.width).attr('height', rect.height)

    // 创建箭头标记
    createArrowMarker(svg)

    // 添加主绘制区域 (用于 zoom)
    svg.append('g').attr('class', 'viz-content')

    // 实现 zoom/pan
    zoomBehavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 3])
      .on('zoom', (event) => {
        svg?.select('.viz-content').attr('transform', event.transform)
      })

    svg.call(zoomBehavior)
    container = select(containerRef.value)
  }

  /** 自适应尺寸 */
  function resize() {
    if (!svgRef.value || !containerRef.value) return
    const rect = containerRef.value.getBoundingClientRect()
    svg?.attr('width', rect.width).attr('height', rect.height)
  }

  /** 渲染当前步骤的链表 */
  function render() {
    if (!svg) return

    const snapshot = store.currentSnapshot
    const { stack, heap } = snapshot

    // 解析链表
    const headInfo = findHeadPointer(stack)
    const nodes = headInfo ? resolveLinkedList(headInfo.pointer, heap) : []

    svg.select('.viz-content').selectAll('*').remove()
    const content = svg.select<SVGGElement>('.viz-content')

    const t = transition().duration(TRANSITION_DURATION)

    // ===== 绘制步骤描述 =====
    if (snapshot.description) {
      content
        .append('text')
        .attr('class', 'step-description')
        .attr('x', 20)
        .attr('y', 30)
        .attr('font-size', 14)
        .attr('fill', '#555')
        .attr('font-family', 'sans-serif')
        .text(`[步 ${store.currentStep + 1}/${store.totalSteps}] ${snapshot.description}`)
    }

    // ===== 绘制 head 标签 =====
    const startX = 60
    const startY = HEADER_HEIGHT + 40

    // Head 标签
    content
      .append('text')
      .attr('class', 'head-label')
      .attr('x', startX)
      .attr('y', startY - 10)
      .attr('text-anchor', 'middle')
      .attr('font-size', 14)
      .attr('font-weight', 'bold')
      .attr('fill', COLORS.headLabel)
      .attr('font-family', 'monospace')
      .text('head')

    // Head 到第一个节点的连线
    if (headInfo && headInfo.pointer.targetId !== null && nodes.length > 0) {
      content
        .append('line')
        .attr('class', 'head-arrow')
        .attr('x1', startX)
        .attr('y1', startY + 5)
        .attr('x2', startX)
        .attr('y2', startY + 25)
        .attr('stroke', COLORS.arrowColor)
        .attr('stroke-width', 2)
    }

    // ===== NULL 情况 =====
    if (nodes.length === 0) {
      content
        .append('rect')
        .attr('class', 'null-node')
        .attr('x', startX - 30)
        .attr('y', startY + 10)
        .attr('width', 60)
        .attr('height', 30)
        .attr('rx', 4)
        .attr('fill', COLORS.nullFill)
        .attr('stroke', COLORS.nullStroke)
        .attr('stroke-width', 2)
        .attr('stroke-dasharray', '4,2')

      content
        .append('text')
        .attr('class', 'null-text')
        .attr('x', startX)
        .attr('y', startY + 30)
        .attr('text-anchor', 'middle')
        .attr('font-size', 14)
        .attr('font-weight', 'bold')
        .attr('fill', COLORS.nullStroke)
        .attr('font-family', 'monospace')
        .text('NULL')

      return
    }

    // ===== 绘制链表节点 =====
    nodes.forEach((node, i) => {
      const x = startX + i * NODE_GAP
      const y = startY + 10

      // 节点背景 (value 区)
      content
        .append('rect')
        .attr('class', `node-bg node-${node.id}`)
        .attr('x', x - NODE_WIDTH / 2)
        .attr('y', y)
        .attr('width', NODE_WIDTH)
        .attr('height', NODE_HEIGHT)
        .attr('rx', 6)
        .attr('fill', COLORS.nodeFill)
        .attr('stroke', COLORS.nodeStroke)
        .attr('stroke-width', 2)

      // 分割线 (value 和 next 指针之间)
      content
        .append('line')
        .attr('class', `node-divider node-${node.id}`)
        .attr('x1', x)
        .attr('y1', y)
        .attr('x2', x)
        .attr('y2', y + NODE_HEIGHT)
        .attr('stroke', COLORS.nodeStroke)
        .attr('stroke-width', 1)

      // value 文字
      const val = getNodeValue(node.obj)
      content
        .append('text')
        .attr('class', `node-value node-${node.id}`)
        .attr('x', x - NODE_WIDTH / 4)
        .attr('y', y + NODE_HEIGHT / 2 + 5)
        .attr('text-anchor', 'middle')
        .attr('font-size', FONT_SIZE)
        .attr('font-weight', 'bold')
        .attr('fill', '#2c3e50')
        .attr('font-family', 'monospace')
        .text(val)

      // next 标签
      content
        .append('text')
        .attr('class', `node-next-label node-${node.id}`)
        .attr('x', x + NODE_WIDTH / 4)
        .attr('y', y + NODE_HEIGHT / 2 - 2)
        .attr('text-anchor', 'middle')
        .attr('font-size', 10)
        .attr('fill', '#95a5a6')
        .attr('font-family', 'monospace')
        .text('next')

      // next 指针类型指示
      const nextField = node.obj.fields.find((f) => f.name === 'next')
      const nextIsNull = nextField && isNull(nextField.value)
      const nextTarget = nextField && isPointer(nextField.value)
        ? (nextField.value as CPointer).targetId
        : null

      content
        .append('text')
        .attr('class', `node-next-type node-${node.id}`)
        .attr('x', x + NODE_WIDTH / 4)
        .attr('y', y + NODE_HEIGHT / 2 + 14)
        .attr('text-anchor', 'middle')
        .attr('font-size', 9)
        .attr('fill', nextIsNull ? '#e74c3c' : '#7f8c8d')
        .attr('font-family', 'monospace')
        .text(nextIsNull ? 'NULL' : `→ #${nextTarget}`)

      // 节点下方的 ID 标签
      content
        .append('text')
        .attr('class', `node-id node-${node.id}`)
        .attr('x', x)
        .attr('y', y + NODE_HEIGHT + 18)
        .attr('text-anchor', 'middle')
        .attr('font-size', 10)
        .attr('fill', '#bdc3c7')
        .attr('font-family', 'monospace')
        .text(`#${node.id}`)
    })

    // ===== 绘制箭头连线 =====
    nodes.forEach((node, i) => {
      if (i >= nodes.length - 1) {
        // 最后一个节点：检查 next 是否 NULL
        const nextField = node.obj.fields.find((f) => f.name === 'next')
        if (nextField && !isNull(nextField.value)) {
          // 指向非 NULL 但不在遍历结果中（环？指向外部？）
          // 这种情况跳过
          return
        }

        // 指向 NULL 的虚线箭头
        const x = startX + i * NODE_GAP + NODE_WIDTH / 2
        const y = startY + 10 + NODE_HEIGHT / 2
        const nullX = x + 35

        content
          .append('line')
          .attr('class', `arrow-null node-${node.id}`)
          .attr('x1', x + 5)
          .attr('y1', y)
          .attr('x2', nullX)
          .attr('y2', y)
          .attr('stroke', COLORS.nullStroke)
          .attr('stroke-width', 1.5)
          .attr('stroke-dasharray', '5,3')
          .attr('marker-end', 'url(#arrowhead)')

        content
          .append('text')
          .attr('class', `null-label node-${node.id}`)
          .attr('x', nullX + 18)
          .attr('y', y + 4)
          .attr('font-size', 11)
          .attr('fill', COLORS.nullStroke)
          .attr('font-family', 'monospace')
          .attr('font-style', 'italic')
          .text('NULL')
      } else {
        // 节点间箭头
        const x1 = startX + i * NODE_GAP + NODE_WIDTH / 2
        const y1 = startY + 10 + NODE_HEIGHT / 2
        const x2 = startX + (i + 1) * NODE_GAP - NODE_WIDTH / 2

        content
          .append('line')
          .attr('class', `arrow-between node-${node.id}`)
          .attr('x1', x1 + 5)
          .attr('y1', y1)
          .attr('x2', x2 - 5)
          .attr('y2', y1)
          .attr('stroke', COLORS.arrowColor)
          .attr('stroke-width', 2)
          .attr('marker-end', 'url(#arrowhead)')
      }
    })

    // ===== 高亮当前操作的节点 (stack 中最近的指针指向) =====
    // 寻找 "new_node" 或 "cur" 等指针
    for (const [varName, v] of Object.entries(stack)) {
      if (varName === 'head') continue
      if (isPointer(v) && v.targetId !== null) {
        const highlightId = v.targetId
        const nodeIndex = nodes.findIndex((n) => n.id === highlightId)
        if (nodeIndex >= 0) {
          const x = startX + nodeIndex * NODE_GAP
          const y = startY + 10

          // 高亮边框
          content
            .append('rect')
            .attr('class', `highlight node-${highlightId}`)
            .attr('x', x - NODE_WIDTH / 2 - 3)
            .attr('y', y - 3)
            .attr('width', NODE_WIDTH + 6)
            .attr('height', NODE_HEIGHT + 6)
            .attr('rx', 8)
            .attr('fill', 'none')
            .attr('stroke', '#f39c12')
            .attr('stroke-width', 3)
            .attr('stroke-dasharray', '6,3')

          // 变量名标签
          content
            .append('text')
            .attr('class', `var-label node-${highlightId}`)
            .attr('x', x)
            .attr('y', y - 10)
            .attr('text-anchor', 'middle')
            .attr('font-size', 11)
            .attr('font-weight', 'bold')
            .attr('fill', '#f39c12')
            .attr('font-family', 'monospace')
            .text(varName)
        }
      }
    }
  }

  /** 重置缩放 */
  function resetZoom() {
    if (!svg || !zoomBehavior) return
    svg.transition().duration(500).call(zoomBehavior.transform, zoomIdentity)
  }

  /** 设置监听 */
  function setupWatchers() {
    // 监听尺寸变化
    if (containerRef.value) {
      const observer = new ResizeObserver(() => {
        resize()
        render()
      })
      observer.observe(containerRef.value)
    }

    // 监听步骤变化
    watch(
      () => store.currentStep,
      () => render(),
      { immediate: false }
    )
  }

  /** 启动渲染器 */
  function start() {
    initCanvas()
    setupWatchers()
    render()
  }

  return {
    start,
    render,
    resetZoom,
    resize,
  }
}
