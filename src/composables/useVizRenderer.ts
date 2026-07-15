/**
 * useVizRenderer — 统一可视化渲染器
 *
 * 根据 trace.layoutHint 自动选择对应布局渲染器：
 * - array_horizontal     → 水平数组
 * - linked_list_horizontal → 链表（含双向）
 * - tree_top_down         → 树形（二叉树/BST/堆）
 * - graph_force           → 力导向图
 * - matrix_grid           → 矩阵网格
 * - stack_vertical        → 垂直栈
 * - queue_horizontal      → 水平队列
 * - hash_table_grid       → 哈希表网格
 */

import { watch, type Ref, type WatchStopHandle } from 'vue'
import { select, type Selection } from 'd3-selection'
import 'd3-transition'
import { zoom, zoomIdentity, type ZoomBehavior } from 'd3-zoom'
import {
  forceSimulation, forceManyBody, forceCenter, forceLink, forceCollide,
  type Simulation, type SimulationLinkDatum, type SimulationNodeDatum,
} from 'd3-force'
import { drag, type D3DragEvent } from 'd3-drag'
import { usePlayerStore } from '../stores/usePlayerStore'
import { findStackEntryByDisplayName, stackBaseName } from '../utils/traceSelection'
import type {
  CVariable, CPointer, CArray, CStruct, CField, HeapObject, CNull,
  TraceStep, LayoutHint
} from '../types/trace'

// ===== 布局常量 =====

const NODE_W = 82, NODE_H = 46, NODE_GAP = 150, HEADER_Y = 60
const VIS_NODE_R = 38
const C = {
  fill: '#dff4f7',
  nodeFill: '#dff4f7',
  stroke: '#137f93',
  valFill: '#d9ecff',
  nullFill: '#f6fafb',
  nullStroke: '#93a8b1',
  arrow: '#c5d2d8',
  headLabel: '#137f93',
  highlight: '#5aaec0',
  text: '#2d3b43',
  nodeText: '#22333b',
  textSec: '#53636b',
  muted: '#8496a0',
  faint: '#bdcbd1',
}

// ===== 工具函数 =====

function isNull(v: CVariable): v is CNull { return v.kind === 'NULL' }
function isPointer(v: CVariable): v is CPointer { return v.kind === 'pointer' }
function isArray(v: CVariable): v is CArray { return v.kind === 'array' }
function isStruct(v: CVariable): v is CStruct { return v.kind === 'struct' }

function hasFields(obj: HeapObject | undefined, names: string[]) {
  return Boolean(obj && names.every(name => obj.fields?.some(f => f.name === name)))
}

function fmtVal(v: CVariable): string {
  switch (v.kind) {
    case 'int': return String(v.value)
    case 'float': return String(v.value)
    case 'char': return `'${v.value}'`
    case 'bool': return v.value ? 'true' : 'false'
    case 'NULL': return 'NULL'
    case 'uninitialized': return '?'
    default: return '?'
  }
}

function createMarker(svg: Selection<SVGSVGElement, unknown, null, undefined>, id: string, color: string, refX = 88) {
  let defs = svg.select<SVGDefsElement>('defs')
  if (defs.empty()) defs = svg.append('defs')

  let marker = defs.select<SVGMarkerElement>(`marker#${id}`)
  if (marker.empty()) marker = defs.append('marker')
  marker
    .attr('id', id)
    .attr('viewBox', '0 0 10 10')
    .attr('refX', refX)
    .attr('refY', 5)
    .attr('markerWidth', 8)
    .attr('markerHeight', 8)
    .attr('orient', 'auto')

  let path = marker.select<SVGPathElement>('path')
  if (path.empty()) path = marker.append('path')
  path
    .attr('d', 'M 0 0 L 10 5 L 0 10 z')
    .attr('fill', color)
}

function createSoftShadow(svg: Selection<SVGSVGElement, unknown, null, undefined>) {
  const defs = svg.select('defs').empty() ? svg.append('defs') : svg.select('defs')
  if (!defs.select('#soft-node-shadow').empty()) return
  const filter = defs.append('filter')
    .attr('id', 'soft-node-shadow')
    .attr('x', '-40%')
    .attr('y', '-40%')
    .attr('width', '180%')
    .attr('height', '180%')
  filter.append('feDropShadow')
    .attr('dx', 0)
    .attr('dy', 10)
    .attr('stdDeviation', 10)
    .attr('flood-color', '#9fb2ba')
    .attr('flood-opacity', 0.22)
}

function renderRoundNode(
  content: Selection<SVGGElement, unknown, null, undefined>,
  x: number,
  y: number,
  label: string,
  radius = VIS_NODE_R
) {
  content.append('circle')
    .attr('cx', x)
    .attr('cy', y)
    .attr('r', radius)
    .attr('fill', C.nodeFill)
    .attr('stroke', C.stroke)
    .attr('stroke-width', 4)
    .attr('filter', 'url(#soft-node-shadow)')

  content.append('text')
    .attr('x', x)
    .attr('y', y + radius * 0.25)
    .attr('text-anchor', 'middle')
    .attr('font-size', Math.max(28, radius * 0.82))
    .attr('font-weight', '600')
    .attr('fill', C.nodeText)
    .attr('font-family', "Inter, 'Segoe UI', system-ui, sans-serif")
    .text(label)
}

// ===== 单向链表解析 =====

function resolveList(headPtr: CPointer, heap: Record<number, HeapObject>): Array<{ id: number; obj: HeapObject }> {
  const nodes: Array<{ id: number; obj: HeapObject }> = []
  if (headPtr.targetId === null) return nodes
  const visited = new Set<number>()
  let cur: number | null = headPtr.targetId
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur)
    const obj: HeapObject | undefined = heap[cur]
    if (!obj) break
    nodes.push({ id: cur, obj })
    const nf: CField | undefined = obj.fields.find(f => f.name === 'next')
    if (!nf) break
    if (isNull(nf.value)) cur = null
    else if (isPointer(nf.value) && nf.value.targetId !== null && hasFields(heap[nf.value.targetId], ['next'])) cur = nf.value.targetId
    else if (isPointer(nf.value)) cur = null
    else break
  }
  return nodes
}

function pointerFromHeapRoot(
  heap: Record<number, HeapObject>,
  childFieldNames: string[],
  preferredType?: string
): CPointer | null {
  const objects = Object.values(heap).filter(obj => {
    if (preferredType && obj.typeName !== preferredType) return false
    return childFieldNames.some(name => obj.fields.some(f => f.name === name))
  })
  if (objects.length === 0) return null

  const referenced = new Set<number>()
  for (const obj of objects) {
    for (const field of obj.fields) {
      if (!childFieldNames.includes(field.name)) continue
      if (isPointer(field.value) && field.value.targetId !== null) {
        referenced.add(field.value.targetId)
      }
    }
  }

  const score = (id: number) => {
    return reachableObjectCount(heap, id, childFieldNames)
  }

  const candidates = objects
    .filter(obj => !referenced.has(obj.id))
    .sort((a, b) => score(b.id) - score(a.id))
  const root = candidates[0] || objects.sort((a, b) => score(b.id) - score(a.id))[0]
  return root ? { kind: 'pointer', targetType: root.typeName, targetId: root.id } : null
}

function reachableObjectCount(
  heap: Record<number, HeapObject>,
  rootId: number | null,
  childFieldNames: string[]
): number {
  if (rootId === null) return 0
  const seen = new Set<number>()
  const walk = (cur: number | null): number => {
    if (cur === null || seen.has(cur)) return 0
    const obj = heap[cur]
    if (!obj) return 0
    seen.add(cur)
    let total = 1
    for (const field of obj.fields) {
      if (!childFieldNames.includes(field.name)) continue
      if (isPointer(field.value) && field.value.targetId !== null && hasFields(heap[field.value.targetId], childFieldNames)) {
        total += walk(field.value.targetId)
      }
    }
    return total
  }
  return walk(rootId)
}

function findStructurePtr(
  stack: Record<string, CVariable>,
  heap: Record<number, HeapObject>,
  childFieldNames: string[],
  preferredNames: string[],
  preferredName?: string
): { name: string; ptr: CPointer } | null {
  const selected = findStackEntryByDisplayName(stack, preferredName)
  if (selected && isPointer(selected.value)) {
    if (selected.value.targetId === null) return { name: selected.name, ptr: selected.value }
    const target = heap[selected.value.targetId]
    if (target && childFieldNames.some(field => target.fields.some(f => f.name === field))) {
      return { name: selected.name, ptr: selected.value }
    }
  }

  const stackCandidates: Array<{ name: string; ptr: CPointer; score: number }> = []
  const addCandidate = (name: string, value: CVariable | undefined, score: number) => {
    if (!value || !isPointer(value) || value.targetId === null) return
    const target = heap[value.targetId]
    if (!target || !childFieldNames.some(field => target.fields.some(f => f.name === field))) return
    stackCandidates.push({ name, ptr: value, score })
  }

  preferredNames.forEach((name, idx) => addCandidate(name, stack[name], 80 - idx))
  for (const [name, value] of Object.entries(stack)) {
    const baseName = stackBaseName(name)
    const nameScore = preferredNames.includes(baseName) ? 70 : 10
    addCandidate(name, value, nameScore)
  }

  if (stackCandidates.length > 0) {
    stackCandidates.sort((a, b) => b.score - a.score)
    const bestType = stackCandidates[0].ptr.targetType
    const inferredRoot = pointerFromHeapRoot(heap, childFieldNames, bestType)
    if (inferredRoot) {
      const stackCount = reachableObjectCount(heap, stackCandidates[0].ptr.targetId, childFieldNames)
      const inferredCount = reachableObjectCount(heap, inferredRoot.targetId, childFieldNames)
      if (inferredCount >= stackCount) return { name: stackCandidates[0].name, ptr: inferredRoot }
    }
    return stackCandidates[0]
  }

  const inferredRoot = pointerFromHeapRoot(heap, childFieldNames)
  return inferredRoot ? { name: preferredNames[0] || 'root', ptr: inferredRoot } : null
}

/** 获取 heap obj 的 value 字段 */
function objVal(obj: HeapObject): string {
  const f = obj.fields.find(f => f.name === 'value' || f.name === 'val')
  return f ? fmtVal(f.value) : '?'
}

function selectedVar<T extends CVariable>(
  stack: Record<string, CVariable>,
  preferredName: string,
  guard: (v: CVariable) => v is T
): T | undefined {
  const preferred = findStackEntryByDisplayName(stack, preferredName)?.value
  if (preferred && guard(preferred)) return preferred
  if (preferredName) return undefined
  return Object.values(stack).find(guard) as T | undefined
}

function namedVar<T extends CVariable>(
  stack: Record<string, CVariable>,
  preferredName: string,
  names: string[],
  guard: (v: CVariable) => v is T
): T | undefined {
  const preferred = findStackEntryByDisplayName(stack, preferredName)?.value
  if (preferred && guard(preferred)) return preferred
  if (preferredName) return undefined
  for (const name of names) {
    const exact = stack[name]
    if (exact && guard(exact)) return exact
  }
  for (const [name, value] of Object.entries(stack)) {
    if (names.includes(stackBaseName(name)) && guard(value)) return value
  }
  return undefined
}

function intByName(stack: Record<string, CVariable>, names: string[], fallback = 0) {
  const value = namedVar(stack, '', names, (v): v is Extract<CVariable, { kind: 'int' }> => v.kind === 'int')
  return value ? value.value : fallback
}

function isPointerArray(v: CVariable): v is CArray {
  return isArray(v) && (/\*/.test(v.typeName || '') || v.elements.some(e => isPointer(e) || isNull(e)))
}

// ===== 渲染器: 链表水平布局 =====

function renderLinkedList(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack, heap } = snap
  const headInfo = findStructurePtr(stack, heap, ['next'], ['head'], preferredName)
  const nodes = headInfo ? resolveList(headInfo.ptr, heap) : []
  const isDoubly = nodes.some(n => n.obj.fields.some(f => f.name === 'prev'))

  const startX = 60, startY = HEADER_Y + 40

  // 步骤描述
  if (snap.description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(snap.description)
  }

  // head 标签
  content.append('text').attr('x', startX).attr('y', startY - 10)
    .attr('text-anchor', 'middle').attr('font-size', 14).attr('font-weight', 'bold')
    .attr('fill', C.headLabel).attr('font-family', 'monospace').text(headInfo?.name || 'head')

  if (headInfo && headInfo.ptr.targetId !== null && nodes.length > 0) {
    content.append('line').attr('x1', startX).attr('y1', startY + 5)
      .attr('x2', startX).attr('y2', startY + 25)
      .attr('stroke', C.arrow).attr('stroke-width', 2)
  }

  // NULL
  if (nodes.length === 0) {
    renderNullBox(content, startX, startY + 10)
    return
  }

  // 节点
  nodes.forEach((node, i) => {
    const x = startX + i * NODE_GAP, y = startY + 10
    const val = objVal(node.obj)

    // 主矩形
    content.append('rect').attr('x', x - NODE_W / 2).attr('y', y)
      .attr('width', NODE_W).attr('height', NODE_H).attr('rx', 6)
      .attr('fill', C.fill).attr('stroke', C.stroke).attr('stroke-width', 2)

    // 分割线
    content.append('line').attr('x1', x).attr('y1', y).attr('x2', x).attr('y2', y + NODE_H)
      .attr('stroke', C.stroke).attr('stroke-width', 1)

    // value
    content.append('text').attr('x', x - NODE_W / 4).attr('y', y + NODE_H / 2 + 5)
      .attr('text-anchor', 'middle').attr('font-size', 16).attr('font-weight', 'bold')
      .attr('fill', C.nodeText).attr('font-family', 'monospace').text(val)

    // next 标签
    content.append('text').attr('x', x + NODE_W / 4).attr('y', y + NODE_H / 2 - 2)
      .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.muted)
      .attr('font-family', 'monospace').text('next')

    const nf = node.obj.fields.find(f => f.name === 'next')
    const nextIsNull = nf && isNull(nf.value)
    content.append('text').attr('x', x + NODE_W / 4).attr('y', y + NODE_H / 2 + 14)
      .attr('text-anchor', 'middle').attr('font-size', 9)
      .attr('fill', nextIsNull ? C.nullStroke : C.muted).attr('font-family', 'monospace')
      .text(nextIsNull ? 'NULL' : 'ptr')

    // prev 标签 (双向链表)
    if (isDoubly) {
      const pf = node.obj.fields.find(f => f.name === 'prev')
      content.append('text').attr('x', x - NODE_W / 4).attr('y', y + NODE_H / 2 + 14)
        .attr('text-anchor', 'middle').attr('font-size', 9).attr('fill', C.muted)
        .attr('font-family', 'monospace')
        .text(pf && isPointer(pf.value) ? 'ptr' : 'NULL')

      content.append('text').attr('x', x - NODE_W / 4).attr('y', y + NODE_H / 2 - 2)
        .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.muted)
        .attr('font-family', 'monospace').text('prev')
    }

    // ID 标签
    content.append('text').attr('x', x).attr('y', y + NODE_H + 18)
      .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.faint)
      .attr('font-family', 'monospace').text(`#${node.id}`)
  })

  // 箭头连线
  nodes.forEach((node, i) => {
    const x1 = startX + i * NODE_GAP + NODE_W / 2
    const y1 = startY + 10 + NODE_H / 2
    if (i < nodes.length - 1) {
      const x2 = startX + (i + 1) * NODE_GAP - NODE_W / 2
      content.append('line').attr('x1', x1 + 14).attr('y1', y1).attr('x2', x2 - 18).attr('y2', y1)
        .attr('stroke', C.arrow).attr('stroke-width', 3).attr('stroke-linecap', 'round').attr('marker-end', 'url(#arrow)')
    } else {
      const nf = node.obj.fields.find(f => f.name === 'next')
      if (nf && isNull(nf.value)) {
        const nx = x1 + 62
        content.append('line').attr('x1', x1 + 14).attr('y1', y1).attr('x2', nx).attr('y2', y1)
          .attr('stroke', C.nullStroke).attr('stroke-width', 2).attr('stroke-dasharray', '5,5')
          .attr('marker-end', 'url(#arrow)')
        content.append('text').attr('x', nx + 24).attr('y', y1 + 4).attr('font-size', 11)
          .attr('fill', C.nullStroke).attr('font-family', 'monospace').attr('font-style', 'italic').text('NULL')
      }
    }
  })

}

function renderNullBox(content: Selection<SVGGElement, unknown, null, undefined>, x: number, y: number) {
  content.append('rect').attr('x', x - 30).attr('y', y).attr('width', 60).attr('height', 30)
    .attr('rx', 4).attr('fill', C.nullFill).attr('stroke', C.nullStroke)
    .attr('stroke-width', 2).attr('stroke-dasharray', '4,2')
  content.append('text').attr('x', x).attr('y', y + 20).attr('text-anchor', 'middle')
    .attr('font-size', 14).attr('font-weight', 'bold').attr('fill', C.nullStroke)
    .attr('font-family', 'monospace').text('NULL')
}

// ===== 渲染器: 水平数组 =====

function renderArray(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const arrVar = selectedVar(snap.stack, preferredName, isArray)
  if (!arrVar) return
  const elems = arrVar.elements
  const cellW = 60, cellH = 40, gap = 2
  const startX = 40, startY = HEADER_Y + 40

  if (snap.description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(snap.description)
  }

  elems.forEach((e, i) => {
    const x = startX + i * (cellW + gap), y = startY
    content.append('rect').attr('x', x).attr('y', y).attr('width', cellW).attr('height', cellH)
      .attr('fill', i % 2 === 0 ? '#e3f2fd' : '#bbdefb').attr('stroke', C.stroke).attr('stroke-width', 1.5)
    content.append('text').attr('x', x + cellW / 2).attr('y', y + cellH / 2 + 5)
      .attr('text-anchor', 'middle').attr('font-size', 18).attr('font-weight', 'bold')
      .attr('fill', C.text).attr('font-family', 'monospace').text(fmtVal(e))
    // 索引
    content.append('text').attr('x', x + cellW / 2).attr('y', y + cellH + 14)
      .attr('text-anchor', 'middle').attr('font-size', 11).attr('fill', C.muted)
      .attr('font-family', 'monospace').text(`[${i}]`)
  })

  // 类型名
  content.append('text').attr('x', startX).attr('y', startY - 10)
    .attr('font-size', 13).attr('fill', C.textSec).attr('font-family', 'monospace')
    .text(arrVar.typeName)
}

/** 将树节点水平居中到画布 */
function centerTree(
  nodes: Array<{ x: number }>,
  content: Selection<SVGGElement, unknown, null, undefined>
) {
  if (nodes.length === 0) return
  const minX = Math.min(...nodes.map(n => n.x))
  const maxX = Math.max(...nodes.map(n => n.x))
  const treeW = maxX - minX
  const svgEl = content.node()?.closest('svg')
  const canvasW = svgEl ? svgEl.clientWidth || 600 : 600
  const offset = (canvasW - treeW) / 2 - minX + 30
  nodes.forEach(n => { n.x += offset })
}

/** 从数组构建堆的树形结构（数组索引→树位置，父在子中间） */
function buildHeapTree(elems: CVariable[], activeSize: number): Array<{ idx: number; val: string; x: number; y: number }> {
  if (elems.length === 0 || activeSize <= 0) return []
  const nodes: Array<{ idx: number; val: string; x: number; y: number }> = []
  const LEAF_GAP = 160, DEPTH_H = 150
  let leafCounter = 0

  function dfs(i: number, depth: number): number {
    if (i >= activeSize) return 0
    const l = 2 * i + 1, r = 2 * i + 2
    const hasL = l < activeSize, hasR = r < activeSize
    let cx: number
    if (!hasL && !hasR) { cx = leafCounter * LEAF_GAP; leafCounter++ }
    else if (!hasL) { cx = dfs(r, depth + 1) }
    else if (!hasR) { cx = dfs(l, depth + 1) }
    else { cx = (dfs(l, depth + 1) + dfs(r, depth + 1)) / 2 }
    nodes.push({ idx: i, val: fmtVal(elems[i]), x: cx, y: depth * DEPTH_H + HEADER_Y + 40 })
    return cx
  }
  dfs(0, 0)
  return nodes
}

function renderHeapTree(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack: st, description } = snap
  // 找 heap 数组和 size
  const preferred = findStackEntryByDisplayName(st, preferredName)?.value
  const heapVar = preferred && isArray(preferred)
    ? preferred as CArray
    : preferredName
      ? undefined
      : st['heap'] && isArray(st['heap']) ? st['heap'] as CArray : undefined
  const sizeVar = st['size']
  const activeSize = sizeVar && sizeVar.kind === 'int' ? sizeVar.value : 0
  if (!heapVar || activeSize === 0) {
    if (description) content.append('text').attr('x', 20).attr('y', 40).attr('font-size', 14)
      .attr('fill', C.textSec).attr('font-family', 'sans-serif').text(description || '(空堆)')
    return
  }
  if (description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(description)
  }
  const nodes = buildHeapTree(heapVar.elements, activeSize)

  // 居中
  centerTree(nodes, content)

  // 连线
  nodes.forEach(n => {
    const lIdx = 2 * n.idx + 1, rIdx = 2 * n.idx + 2
    ;[lIdx, rIdx].forEach(childIdx => {
      if (childIdx < activeSize) {
        const child = nodes.find(c => c.idx === childIdx)
        if (child) {
          content.append('line')
            .attr('x1', n.x)
            .attr('y1', n.y + VIS_NODE_R - 4)
            .attr('x2', child.x)
            .attr('y2', child.y - VIS_NODE_R + 4)
            .attr('stroke', C.arrow)
            .attr('stroke-width', 7)
            .attr('stroke-linecap', 'round')
        }
      }
    })
  })

  // 节点
  nodes.forEach(n => {
    renderRoundNode(content, n.x, n.y, n.val)
    // 数组索引
    content.append('text').attr('x', n.x).attr('y', n.y + VIS_NODE_R + 24).attr('text-anchor', 'middle')
      .attr('font-size', 11).attr('fill', C.faint).attr('font-family', 'monospace').text(`[${n.idx}]`)
  })
}

// ===== 渲染器: 树形自上而下 (二叉树/BST/堆) =====

interface TreeNode { id: number; obj: HeapObject; x: number; y: number }

function buildTree(rootPtr: CPointer, heap: Record<number, HeapObject>): TreeNode[] {
  if (rootPtr.targetId === null) return []
  const nodes: TreeNode[] = []
  const visited = new Set<number>()
  const LEAF_GAP = 160
  const DEPTH_H = 150
  let leafCounter = 0

  function dfs(id: number, depth: number): number {
    if (visited.has(id)) return 0
    visited.add(id)
    const obj = heap[id]
    if (!obj) return 0

    const lf = obj.fields.find(f => f.name === 'left')
    const rf = obj.fields.find(f => f.name === 'right')
    const lId = (lf && isPointer(lf.value) && lf.value.targetId !== null && !visited.has(lf.value.targetId) && hasFields(heap[lf.value.targetId], ['left', 'right'])) ? lf.value.targetId : null
    const rId = (rf && isPointer(rf.value) && rf.value.targetId !== null && !visited.has(rf.value.targetId) && hasFields(heap[rf.value.targetId], ['left', 'right'])) ? rf.value.targetId : null

    let cx: number
    if (lId === null && rId === null) { cx = leafCounter * LEAF_GAP; leafCounter++ }
    else if (lId === null) { cx = dfs(rId!, depth + 1) }
    else if (rId === null) { cx = dfs(lId, depth + 1) }
    else { cx = (dfs(lId, depth + 1) + dfs(rId, depth + 1)) / 2 }

    nodes.push({ id, obj, x: cx, y: depth * DEPTH_H + HEADER_Y + 40 })
    return cx
  }

  dfs(rootPtr.targetId, 0)
  return nodes
}

function renderTree(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack, heap } = snap

  // 堆（数组形式展开）：检测是否有名为 "heap" 的整型数组变量
  const heapArr = stack['heap'] && isArray(stack['heap']) ? stack['heap'] as CArray : undefined
  const sizeVar = stack['size']
  if (heapArr && sizeVar && sizeVar.kind === 'int') {
    renderHeapTree(content, snap, preferredName)
    return
  }

  // 指针树（二叉树/BST）
  const rootPtr = findStructurePtr(stack, heap, ['left', 'right'], ['root'], preferredName)
  if (!rootPtr || rootPtr.ptr.targetId === null) {
    if (snap.description) content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14)
      .attr('fill', C.textSec).attr('font-family', 'sans-serif').text(snap.description || '(空树)')
    return
  }

  const treeNodes = buildTree(rootPtr.ptr, heap)
  if (treeNodes.length === 0) return

  // 居中：计算树的总宽度，偏移到画布中心
  centerTree(treeNodes, content)

  if (snap.description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(snap.description)
  }

  // 连线
  treeNodes.forEach(n => {
    const lf = n.obj.fields.find(f => f.name === 'left')
    const rf = n.obj.fields.find(f => f.name === 'right')
    ;[lf, rf].forEach(f => {
      const targetId = f && isPointer(f.value) ? f.value.targetId : null
      if (targetId !== null && hasFields(heap[targetId], ['left', 'right'])) {
        const child = treeNodes.find(c => c.id === targetId)
        if (child) {
          content.append('line').attr('x1', n.x).attr('y1', n.y + VIS_NODE_R - 4)
            .attr('x2', child.x).attr('y2', child.y - VIS_NODE_R + 4)
            .attr('stroke', C.arrow).attr('stroke-width', 7)
            .attr('stroke-linecap', 'round')
        }
      } else if (f && isNull(f.value)) {
        return
      }
    })
  })

  // 节点
  treeNodes.forEach(n => {
    const val = objVal(n.obj)
    renderRoundNode(content, n.x, n.y, val)
  })

}

// ===== 力导向图 状态 =====

let graphSimulation: Simulation<GSimNode, GSimLink> | null = null

interface GSimNode extends SimulationNodeDatum {
  id: number
  val: string
}
interface GSimLink extends SimulationLinkDatum<GSimNode> {
  weight: number
}

// ===== 渲染器: 力导向图 (邻接表) =====

function renderGraphForce(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack: st, heap, description } = snap

  // 停止旧仿真
  if (graphSimulation) { graphSimulation.stop(); graphSimulation = null }

  // 在 stack 中找到 GNode 数组
  const preferred = findStackEntryByDisplayName(st, preferredName)?.value
  const graphVar = preferred && isArray(preferred)
    ? preferred as CArray
    : preferredName
      ? undefined
      : Object.values(st).find(v => isArray(v) && (v as CArray).typeName.startsWith('GNode')) as CArray | undefined
  if (!graphVar) {
    if (description) content.append('text').attr('x', 20).attr('y', 40).attr('font-size', 14)
      .attr('fill', C.textSec).attr('font-family', 'sans-serif').text(description || '(无图数据)')
    return
  }

  if (description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(description)
  }

  const elems = graphVar.elements

  // 构建节点数据
  const simNodes: GSimNode[] = []
  const nodeMap = new Map<number, GSimNode>()
  const linkData: Array<{ source: number; target: number; weight: number }> = []
  const seenLinks = new Set<string>()

  elems.forEach((e, i) => {
    if (!isStruct(e)) return
    const idField = e.fields.find(f => f.name === 'id')
    const valField = e.fields.find(f => f.name === 'value')
    const adjField = e.fields.find(f => f.name === 'adj')
    const id = idField && idField.value.kind === 'int' ? idField.value.value : i
    const val = valField ? fmtVal(valField.value) : String(i)
    const node: GSimNode = { id, val }
    simNodes.push(node)
    nodeMap.set(id, node)

    // 解析邻接链表
    if (adjField && isPointer(adjField.value)) {
      let curId: number | null = adjField.value.targetId
      while (curId !== null) {
        const edgeObj = heap[curId]
        if (!edgeObj) break
        const tgt = edgeObj.fields.find(f => f.name === 'target')
        const wt = edgeObj.fields.find(f => f.name === 'weight')
        const nxt = edgeObj.fields.find(f => f.name === 'next')
        if (tgt && tgt.value.kind === 'int') {
          const target = tgt.value.value
          const weight = wt && wt.value.kind === 'int' ? wt.value.value : 1
          const key = [id, target].sort().join('-')
          if (!seenLinks.has(key)) {
            seenLinks.add(key)
            linkData.push({ source: id, target, weight })
          }
        }
        if (nxt && isPointer(nxt.value) && nxt.value.targetId !== null) curId = nxt.value.targetId
        else curId = null
      }
    }
  })

  // 构建仿真链接
  const simLinks: GSimLink[] = linkData.flatMap(link => {
    const source = nodeMap.get(link.source)
    const target = nodeMap.get(link.target)
    return source && target ? [{ source, target, weight: link.weight }] : []
  })

  // 获取画布尺寸
  const svgEl = content.node()?.closest('svg')
  const w = svgEl ? svgEl.clientWidth || 600 : 600
  const h = svgEl ? svgEl.clientHeight || 400 : 400

  // 创建 SVG 组
  const linkG = content.append('g').attr('class', 'graph-links')
  const nodeG = content.append('g').attr('class', 'graph-nodes')
  const labelG = content.append('g').attr('class', 'graph-labels')

  // 绘制边
  const linkSel = linkG.selectAll<SVGLineElement, GSimLink>('line')
    .data(simLinks)
    .join('line')
    .attr('stroke', C.arrow)
    .attr('stroke-width', 6)
    .attr('stroke-linecap', 'round')

  // 权重标签
  const labelBgSel = labelG.selectAll<SVGRectElement, GSimLink>('rect')
    .data(simLinks)
    .join('rect')
    .attr('width', 34)
    .attr('height', 18)
    .attr('rx', 9)
    .attr('fill', '#fbfdfe')
    .attr('opacity', 0.92)
    .attr('stroke', '#d9e8eb')
    .attr('stroke-width', 1)

  const labelSel = labelG.selectAll<SVGTextElement, GSimLink>('text')
    .data(simLinks)
    .join('text')
    .attr('font-size', 12)
    .attr('fill', C.muted)
    .attr('font-family', "Inter, 'Segoe UI', system-ui, sans-serif")
    .attr('font-weight', '700')
    .attr('text-anchor', 'middle')
    .text(d => `w:${d.weight}`)

  // 绘制节点
  const nodeSel = nodeG.selectAll<SVGGElement, GSimNode>('g')
    .data(simNodes)
    .join('g')
    .call(
      drag<SVGGElement, GSimNode>()
        .on('start', (event: D3DragEvent<SVGGElement, GSimNode, GSimNode>, d) => {
          if (!event.active) graphSimulation?.alphaTarget(0.3).restart()
          d.fx = d.x; d.fy = d.y
        })
        .on('drag', (event: D3DragEvent<SVGGElement, GSimNode, GSimNode>, d) => {
          d.fx = event.x; d.fy = event.y
        })
        .on('end', (event: D3DragEvent<SVGGElement, GSimNode, GSimNode>, d) => {
          if (!event.active) graphSimulation?.alphaTarget(0)
          d.fx = null; d.fy = null
        })
    )

  // 节点圆圈
  nodeSel.append('circle')
    .attr('r', VIS_NODE_R)
    .attr('fill', C.nodeFill)
    .attr('stroke', C.stroke)
    .attr('stroke-width', 4)
    .attr('filter', 'url(#soft-node-shadow)')

  // 节点值文字
  nodeSel.append('text')
    .attr('text-anchor', 'middle')
    .attr('dy', 14)
    .attr('font-size', Math.max(26, VIS_NODE_R * 0.78))
    .attr('font-weight', '600')
    .attr('fill', C.nodeText)
    .attr('font-family', "Inter, 'Segoe UI', system-ui, sans-serif")
    .text(d => d.val)

  // 节点 ID 标签
  nodeSel.append('text')
    .attr('text-anchor', 'middle')
    .attr('dy', VIS_NODE_R + 20)
    .attr('font-size', 11)
    .attr('fill', C.faint)
    .attr('font-family', 'monospace')
    .text(d => `#${d.id}`)

  // 创建力仿真
  const simulation = forceSimulation<GSimNode, GSimLink>(simNodes)
    .force('link', forceLink<GSimNode, GSimLink>(simLinks).distance(190))
    .force('charge', forceManyBody<GSimNode>().strength(-720))
    .force('center', forceCenter<GSimNode>(w / 2, h / 2))
    .force('collide', forceCollide<GSimNode>(VIS_NODE_R + 22))
    .on('tick', () => {
      linkSel
        .attr('x1', d => (d.source as GSimNode).x!)
        .attr('y1', d => (d.source as GSimNode).y!)
        .attr('x2', d => (d.target as GSimNode).x!)
        .attr('y2', d => (d.target as GSimNode).y!)

      labelSel
        .attr('x', d => ((d.source as GSimNode).x! + (d.target as GSimNode).x!) / 2)
        .attr('y', d => ((d.source as GSimNode).y! + (d.target as GSimNode).y!) / 2 - 5)
      labelBgSel
        .attr('x', d => ((d.source as GSimNode).x! + (d.target as GSimNode).x!) / 2 - 17)
        .attr('y', d => ((d.source as GSimNode).y! + (d.target as GSimNode).y!) / 2 - 20)

      nodeSel.attr('transform', d => `translate(${d.x},${d.y})`)
    })
  graphSimulation = simulation

  // 预热仿真到稳定
  for (let i = 0; i < 120; i++) simulation.tick()
  simulation.stop()
  // 手动触发最后一次 tick 更新
  linkSel
    .attr('x1', d => (d.source as GSimNode).x!)
    .attr('y1', d => (d.source as GSimNode).y!)
    .attr('x2', d => (d.target as GSimNode).x!)
    .attr('y2', d => (d.target as GSimNode).y!)
  labelSel
    .attr('x', d => ((d.source as GSimNode).x! + (d.target as GSimNode).x!) / 2)
    .attr('y', d => ((d.source as GSimNode).y! + (d.target as GSimNode).y!) / 2 - 5)
  labelBgSel
    .attr('x', d => ((d.source as GSimNode).x! + (d.target as GSimNode).x!) / 2 - 17)
    .attr('y', d => ((d.source as GSimNode).y! + (d.target as GSimNode).y!) / 2 - 20)
  nodeSel.attr('transform', d => `translate(${d.x},${d.y})`)
}

// ===== 渲染器: 矩阵网格 =====

function renderMatrix(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const preferred = findStackEntryByDisplayName(snap.stack, preferredName)?.value
  const matVar = preferred && isArray(preferred)
    ? preferred as CArray
    : preferredName
      ? undefined
      : Object.values(snap.stack).find(v => isArray(v) && (v as CArray).typeName.startsWith('int[')) as CArray | undefined
  if (!matVar) return
  const rows = matVar.elements
  const cellS = 36
  const startX = 40, startY = HEADER_Y + 20

  if (snap.description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(snap.description)
  }

  rows.forEach((row, ri) => {
    if (!isArray(row)) return
    const cols = (row as CArray).elements
    cols.forEach((cell, ci) => {
      const x = startX + ci * (cellS + 2), y = startY + ri * (cellS + 2)
      const v = fmtVal(cell)
      content.append('rect').attr('x', x).attr('y', y).attr('width', cellS).attr('height', cellS)
        .attr('fill', v === '0' ? '#f5f5f5' : '#e3f2fd').attr('stroke', '#90a4ae').attr('stroke-width', 1)
      content.append('text').attr('x', x + cellS / 2).attr('y', y + cellS / 2 + 5)
        .attr('text-anchor', 'middle').attr('font-size', 14).attr('fill', C.text)
        .attr('font-family', 'monospace').text(v)
    })
    // 行号
    content.append('text').attr('x', startX - 5).attr('y', startY + ri * (cellS + 2) + cellS / 2 + 4)
      .attr('text-anchor', 'end').attr('font-size', 10).attr('fill', C.muted)
      .attr('font-family', 'monospace').text(`[${ri}]`)
  })
}

// ===== 渲染器: 垂直栈 =====

function renderStack(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack: st, description } = snap
  const arrVar = namedVar(st, preferredName, ['stack'], isArray)
  const topVal = intByName(st, ['top'], -1)
  const elems = arrVar ? arrVar.elements : []
  const cellW = 100, cellH = 32
  const startX = 60, startY = HEADER_Y + 20

  if (description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(description)
  }

  // 从栈顶往下画
  for (let i = topVal; i >= 0; i--) {
    const idx = topVal - i
    const x = startX, y = startY + idx * (cellH + 2)
    const val = i < elems.length ? fmtVal(elems[i]) : '?'
    const isTop = i === topVal
    content.append('rect').attr('x', x).attr('y', y).attr('width', cellW).attr('height', cellH)
      .attr('rx', isTop ? 6 : 0).attr('fill', isTop ? '#fff9c4' : '#e3f2fd')
      .attr('stroke', isTop ? C.highlight : C.stroke).attr('stroke-width', isTop ? 2.5 : 1)
    content.append('text').attr('x', x + cellW / 2).attr('y', y + cellH / 2 + 5)
      .attr('text-anchor', 'middle').attr('font-size', 15).attr('font-weight', isTop ? 'bold' : 'normal')
      .attr('fill', C.text).attr('font-family', 'monospace').text(val)
    // 索引
    content.append('text').attr('x', x - 8).attr('y', y + cellH / 2 + 4).attr('text-anchor', 'end')
      .attr('font-size', 10).attr('fill', C.muted).attr('font-family', 'monospace').text(`[${i}]`)
  }

  // top 标签
  if (topVal >= 0) {
    const idx = 0
    const y = startY + idx * (cellH + 2)
    content.append('text').attr('x', startX + cellW + 12).attr('y', y + cellH / 2 + 4)
      .attr('font-size', 12).attr('font-weight', 'bold').attr('fill', C.headLabel)
      .attr('font-family', 'monospace').text('← top')
  }

  if (topVal === -1) {
    renderNullBox(content, startX + cellW / 2, startY)
    content.append('text').attr('x', startX + cellW / 2).attr('y', startY - 8)
      .attr('text-anchor', 'middle').attr('font-size', 12).attr('fill', C.muted)
      .attr('font-family', 'monospace').text('空栈')
  }
}

// ===== 渲染器: 水平队列 =====

function renderQueue(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack: st, description } = snap
  const arrVar = namedVar(st, preferredName, ['queue'], isArray)
  const front = intByName(st, ['front'], 0)
  const rear = intByName(st, ['rear'], 0)
  const elems = arrVar ? arrVar.elements : []
  const cellW = 56, cellH = 40
  const startX = 40, startY = HEADER_Y + 40

  if (description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(description)
  }

  // 只显示有意义的部分
  const showCount = Math.min(elems.length, Math.max(rear + 1, front + 1, 8))
  for (let i = 0; i < showCount; i++) {
    const x = startX + i * (cellW + 2), y = startY
    const inRange = i >= front && i < rear
    const val = inRange && i < elems.length ? fmtVal(elems[i]) : ''
    const isFront = i === front
    const isRearSlot = i === rear
    const fill = inRange ? (isFront ? '#fff9c4' : '#e3f2fd') : isRearSlot ? '#eef7f0' : '#f5f5f5'
    const stroke = isFront && inRange ? C.highlight : isRearSlot ? '#4caf50' : '#90a4ae'
    content.append('rect').attr('x', x).attr('y', y).attr('width', cellW).attr('height', cellH)
      .attr('rx', 4).attr('fill', fill).attr('stroke', stroke).attr('stroke-width', (isFront && inRange) || isRearSlot ? 2.5 : 1)
    if (val) {
      content.append('text').attr('x', x + cellW / 2).attr('y', y + cellH / 2 + 5)
        .attr('text-anchor', 'middle').attr('font-size', 15).attr('font-weight', isFront ? 'bold' : 'normal')
        .attr('fill', C.text).attr('font-family', 'monospace').text(val)
    }
    content.append('text').attr('x', x + cellW / 2).attr('y', y + cellH + 13)
      .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.muted)
      .attr('font-family', 'monospace').text(`[${i}]`)
  }

  // 标记
  if (front < showCount && front < rear) {
    const fx = startX + front * (cellW + 2)
    content.append('text').attr('x', fx + cellW / 2).attr('y', startY - 8)
      .attr('text-anchor', 'middle').attr('font-size', 11).attr('font-weight', 'bold')
      .attr('fill', C.highlight).attr('font-family', 'monospace').text('front')
  }
  if (rear < showCount) {
    const rx = startX + rear * (cellW + 2)
    content.append('text').attr('x', rx + cellW / 2).attr('y', startY + cellH + 28)
      .attr('text-anchor', 'middle').attr('font-size', 11).attr('font-weight', 'bold')
      .attr('fill', '#4caf50').attr('font-family', 'monospace').text('rear')
  }
}

// ===== 渲染器: 哈希表网格 =====

function renderHashTable(content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName = '') {
  const { stack: st, heap, description } = snap
  const tableVar = namedVar(st, preferredName, ['table'], isPointerArray)
  if (!tableVar) return
  const buckets = tableVar.elements
  const cellW = 72, cellH = 30, gapX = 8
  const startX = 20, startY = HEADER_Y + 20

  if (description) {
    content.append('text').attr('x', 20).attr('y', 30).attr('font-size', 14).attr('fill', C.textSec)
      .attr('font-family', 'sans-serif').text(description)
  }

  buckets.forEach((b, i) => {
    const x = startX + i * (cellW + gapX)
    // bucket 索引
    content.append('text').attr('x', x + cellW / 2).attr('y', startY - 5)
      .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.muted)
      .attr('font-family', 'monospace').text(`[${i}]`)
    // bucket cell
    content.append('rect').attr('x', x).attr('y', startY).attr('width', cellW).attr('height', cellH)
      .attr('rx', 3).attr('fill', '#f5f5f5').attr('stroke', '#90a4ae').attr('stroke-width', 1)

    // 检查 bucket 是否指向 Entry
    if (isPointer(b) && b.targetId !== null) {
      // 遍历链表
      let curId: number | null = b.targetId
      let entryY = startY + cellH + 10
      while (curId !== null) {
        const entry: HeapObject | undefined = heap[curId]
        if (!entry) break
        const kf: CField | undefined = entry.fields.find(f => f.name === 'key')
        const vf: CField | undefined = entry.fields.find(f => f.name === 'value')
        const nf: CField | undefined = entry.fields.find(f => f.name === 'next')
        const key = kf ? fmtVal(kf.value) : '?'
        const val = vf ? fmtVal(vf.value) : '?'

        content.append('rect').attr('x', x).attr('y', entryY).attr('width', cellW).attr('height', cellH + 22)
          .attr('rx', 3).attr('fill', C.valFill).attr('stroke', C.stroke).attr('stroke-width', 1.5)
        content.append('text').attr('x', x + cellW / 2).attr('y', entryY + 17)
          .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.text)
          .attr('font-family', 'monospace').text(`k=${key}`)
        content.append('text').attr('x', x + cellW / 2).attr('y', entryY + 34)
          .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.text)
          .attr('font-family', 'monospace').text(`v=${val}`)

        if (nf && isPointer(nf.value) && nf.value.targetId !== null) {
          curId = nf.value.targetId
          entryY += cellH + 28
          // 向下箭头
          content.append('line').attr('x1', x + cellW / 2).attr('y1', entryY - 6)
            .attr('x2', x + cellW / 2).attr('y2', entryY - 1)
            .attr('stroke', C.arrow).attr('stroke-width', 1.5)
            .attr('marker-end', 'url(#arrow-small)')
        } else {
          curId = null
        }
      }
    } else {
      content.append('text').attr('x', x + cellW / 2).attr('y', startY + cellH / 2 + 5)
        .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', C.muted)
        .attr('font-family', 'monospace').text('∅')
    }
  })
}

// ===== 主渲染器 =====

const LAYOUT_RENDERERS: Record<string, (content: Selection<SVGGElement, unknown, null, undefined>, snap: TraceStep, preferredName?: string) => void> = {
  array_horizontal: renderArray,
  linked_list_horizontal: renderLinkedList,
  tree_top_down: renderTree,
  graph_force: renderGraphForce,
  matrix_grid: renderMatrix,
  stack_vertical: renderStack,
  queue_horizontal: renderQueue,
  hash_table_grid: renderHashTable,
}

function layoutForSelectedObject(snap: TraceStep, preferredName: string, fallback: LayoutHint): LayoutHint {
  if (!preferredName) return fallback
  const value = findStackEntryByDisplayName(snap.stack, preferredName)?.value
  if (!value) return fallback
  if (isPointer(value)) {
    const target = value.targetId !== null ? snap.heap[value.targetId] : undefined
    if (target?.fields?.some(f => f.name === 'left') && target?.fields?.some(f => f.name === 'right')) return 'tree_top_down'
    if (target?.fields?.some(f => f.name === 'next')) return 'linked_list_horizontal'
    return fallback
  }
  if (isArray(value)) {
    if (value.typeName.startsWith('GNode')) return 'graph_force'
    if (value.elements.some(isArray)) return 'matrix_grid'
    const name = stackBaseName(preferredName)
    if (name === 'stack') return 'stack_vertical'
    if (name === 'queue') return 'queue_horizontal'
    if (name === 'table' || isPointerArray(value)) return 'hash_table_grid'
    return 'array_horizontal'
  }
  return fallback
}

function canRenderSnapshot(snap: TraceStep, hint: LayoutHint, selectedName: string): boolean {
  const stack = snap.stack || {}
  const heap = snap.heap || {}

  if (hint === 'tree_top_down') {
    const selected = findStackEntryByDisplayName(stack, selectedName)?.value
    const heapArr = !selectedName || (selected && isArray(selected))
      ? stack['heap'] && isArray(stack['heap']) ? stack['heap'] as CArray : undefined
      : undefined
    const sizeVar = stack['size']
    if (heapArr && sizeVar && sizeVar.kind === 'int' && sizeVar.value > 0) return true
    const rootPtr = findStructurePtr(stack, heap, ['left', 'right'], ['root'], selectedName)
    return Boolean(rootPtr && rootPtr.ptr.targetId !== null && buildTree(rootPtr.ptr, heap).length > 0)
  }

  if (hint === 'linked_list_horizontal') {
    const headInfo = findStructurePtr(stack, heap, ['next'], ['head'], selectedName)
    if (headInfo) return true
    return !selectedName && Boolean(stack.head && (isPointer(stack.head) || isNull(stack.head)))
  }

  if (hint === 'array_horizontal') return Boolean(selectedVar(stack, selectedName, isArray))
  if (hint === 'matrix_grid') {
    const preferred = findStackEntryByDisplayName(stack, selectedName)?.value
    return Boolean((preferred && isArray(preferred)) || (!selectedName && Object.values(stack).some(v => isArray(v) && (v as CArray).elements.some(isArray))))
  }
  if (hint === 'stack_vertical') return Boolean(namedVar(stack, selectedName, ['stack'], isArray))
  if (hint === 'queue_horizontal') return Boolean(namedVar(stack, selectedName, ['queue'], isArray))
  if (hint === 'hash_table_grid') return Boolean(namedVar(stack, selectedName, ['table'], isPointerArray))
  if (hint === 'graph_force') {
    const preferred = findStackEntryByDisplayName(stack, selectedName)?.value
    return Boolean((preferred && isArray(preferred)) || (!selectedName && Object.values(stack).some(v => isArray(v) && (v as CArray).typeName.startsWith('GNode'))))
  }

  return false
}

export function useVizRenderer(
  svgRef: Ref<SVGSVGElement | null>,
  containerRef: Ref<HTMLDivElement | null>
) {
  const store = usePlayerStore()

  let svg: Selection<SVGSVGElement, unknown, null, undefined> | null = null
  let zoomBehavior: ZoomBehavior<SVGSVGElement, unknown> | null = null
  let resizeObserver: ResizeObserver | null = null
  const stopWatchers: WatchStopHandle[] = []

  function initCanvas() {
    if (!svgRef.value || !containerRef.value) return
    svg = select(svgRef.value)
    svg.selectAll('*').remove()
    const rect = containerRef.value.getBoundingClientRect()
    svg.attr('width', rect.width).attr('height', rect.height)

    createMarker(svg, 'arrow', C.arrow, 88)
    createMarker(svg, 'arrow-small', C.arrow, 8)
    createSoftShadow(svg)
    svg.append('g').attr('class', 'viz-content')

    zoomBehavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 3])
      .on('zoom', (event) => { svg?.select('.viz-content').attr('transform', event.transform) })
    svg.call(zoomBehavior)
  }

  function resize() {
    if (!svgRef.value || !containerRef.value) return
    const rect = containerRef.value.getBoundingClientRect()
    svg?.attr('width', rect.width).attr('height', rect.height)
  }

  function render() {
    if (!svg) return
    const snapshot = store.currentSnapshot
    const selectedName = store.selectedObjectName
    const fallbackHint = store.trace.layoutHint || 'linked_list_horizontal'
    let hint: LayoutHint = layoutForSelectedObject(snapshot, selectedName, fallbackHint)
    let renderSnapshot = snapshot

    if (!canRenderSnapshot(renderSnapshot, hint, selectedName)) {
      for (let i = store.currentStep - 1; i >= 0; i--) {
        const candidate = store.trace.trace[i]
        const candidateHint = layoutForSelectedObject(candidate, selectedName, fallbackHint)
        if ((selectedName || candidateHint === hint) && canRenderSnapshot(candidate, candidateHint, selectedName)) {
          renderSnapshot = candidate
          hint = candidateHint
          break
        }
      }
    }

    const renderer = LAYOUT_RENDERERS[hint]

    svg.select('.viz-content').selectAll('*').remove()
    const content = svg.select<SVGGElement>('.viz-content')

    if (renderer) {
      renderer(content, renderSnapshot, selectedName)
    } else {
      content.append('text').attr('x', 20).attr('y', 40).attr('font-size', 16).attr('fill', '#999')
        .attr('font-family', 'sans-serif')
        .text(`未知布局: ${hint}`)
    }
  }

  function resetZoom() {
    if (!svg || !zoomBehavior) return
    svg.transition().duration(500).call(zoomBehavior.transform, zoomIdentity)
  }

  function setupWatchers() {
    if (containerRef.value) {
      resizeObserver = new ResizeObserver(() => { resize(); render() })
      resizeObserver.observe(containerRef.value)
    }
    // 步骤变化或 trace 变化时重绘
    stopWatchers.push(watch(() => store.currentStep, () => render(), { immediate: false }))
    stopWatchers.push(watch(() => store.traceKey, () => { render() }, { immediate: false }))
  }

  function start() {
    stop()
    initCanvas()
    setupWatchers()
    render()
  }

  function stop() {
    resizeObserver?.disconnect()
    resizeObserver = null
    stopWatchers.splice(0).forEach(stopWatcher => stopWatcher())
    graphSimulation?.stop()
    graphSimulation = null
    svg?.on('.zoom', null)
    svg = null
    zoomBehavior = null
  }

  return { start, render, resetZoom, resize, stop }
}
