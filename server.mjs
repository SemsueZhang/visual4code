import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile, rm, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const PORT = Number(process.env.VISUAL4CODE_API_PORT || 8787)
const HOST = process.env.VISUAL4CODE_API_HOST || '127.0.0.1'
const MAX_BODY_SIZE = 512 * 1024

function jsonResponse(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_SIZE) {
        reject(new Error('代码过大，请控制在 512KB 以内。'))
        req.destroy()
        return
      }
      raw += chunk
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('请求体不是有效 JSON。'))
      }
    })
    req.on('error', reject)
  })
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

function sourceLines(code) {
  return stripComments(code)
    .split(/\r?\n/)
    .map((text, idx) => ({ text, line: idx + 1 }))
}

function sourceStatements(code) {
  const statements = []
  for (const { text, line } of sourceLines(code)) {
    const parts = text.split(';')
    for (let idx = 0; idx < parts.length - 1; idx++) {
      let part = parts[idx].trim()
      const braceIndex = part.lastIndexOf('{')
      if (braceIndex >= 0) part = part.slice(braceIndex + 1).trim()
      const statement = `${part};`
      if (statement !== ';') statements.push({ text: statement, line })
    }
  }
  return statements
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function intValue(value) {
  return { kind: 'int', value: Number(value) || 0 }
}

function floatValue(value) {
  return { kind: 'float', value: Number(value) || 0 }
}

function nullValue() {
  return { kind: 'NULL' }
}

function pointerValue(targetType, targetId) {
  return { kind: 'pointer', targetType, targetId }
}

function arrayValue(typeName, elements) {
  return { kind: 'array', typeName, elements }
}

function structValue(typeName, fields) {
  return { kind: 'struct', typeName, fields }
}

function numericValue(raw) {
  return raw.includes('.') ? floatValue(raw) : intValue(raw)
}

function parseNumbers(text) {
  return [...String(text).matchAll(/[-+]?\d+(?:\.\d+)?/g)].map(m => m[0])
}

function parseStructs(code) {
  const structs = new Map()
  const re = /typedef\s+struct(?:\s+([A-Za-z_]\w*))?\s*\{([\s\S]*?)\}\s*([A-Za-z_]\w*)\s*;/g
  for (const m of code.matchAll(re)) {
    const structName = m[1] || m[3]
    const alias = m[3] || structName
    const fields = []
    for (const raw of m[2].split(';')) {
      const line = raw.trim()
      if (!line) continue
      const field = line.match(/(.+?)\s+(\*?\s*[A-Za-z_]\w*)$/)
      if (!field) continue
      const type = field[1].replace(/\s+/g, ' ').trim()
      const namePart = field[2].replace(/\s+/g, '')
      const pointer = namePart.startsWith('*') || /\*$/.test(type)
      fields.push({
        name: namePart.replace(/^\*/, ''),
        type: type.replace(/\*$/, '').trim(),
        pointer,
      })
    }
    structs.set(alias, { name: alias, structName, fields })
    structs.set(structName, { name: alias, structName, fields })
  }
  return structs
}

function semanticHints(code, structs) {
  const clean = stripComments(code)
  const lower = clean.toLowerCase()
  const names = {
    functions: [...clean.matchAll(/\b(?:void|int|long|short|float|double|bool|char|[A-Za-z_]\w*\s*\*?)\s+([A-Za-z_]\w*)\s*\(/g)].map(m => m[1].toLowerCase()),
    variables: [...clean.matchAll(/\b([A-Za-z_]\w*)\s*(?:\[|=|;|,)/g)].map(m => m[1].toLowerCase()),
  }
  const hasWord = (...words) => words.some(word => lower.includes(word.toLowerCase()))
  const hasFn = (...words) => words.some(word => names.functions.some(fn => fn.includes(word.toLowerCase())))
  const hasVar = (...words) => words.some(word => names.variables.includes(word.toLowerCase()))
  const structList = [...structs.values()]
  const hasFields = (...fields) => structList.some(s => fields.every(field => s.fields.some(f => f.name === field)))

  return {
    isCOrCpp: /#include|typedef\s+struct|\bstruct\b|\bint\s+main\s*\(|\bmalloc\s*\(|\bnew\s+[A-Za-z_]\w*/.test(clean),
    graph: hasFields('id', 'adj') || hasFields('target', 'next') || hasWord('adjacency', 'graph') || hasFn('addedge', 'add_edge'),
    tree: hasFields('left', 'right') || hasWord('treenode', 'binarytree', 'bst') || hasFn('createnode', 'newnode', 'insertbst'),
    linkedList: hasFields('next') || hasWord('linkedlist', 'linked_list') || hasFn('append', 'push_back'),
    doublyLinkedList: hasFields('prev', 'next'),
    stack: hasVar('top', 'stack') || (hasFn('push') && hasFn('pop')),
    queue: (hasVar('front') && hasVar('rear')) || hasFn('enqueue', 'dequeue'),
    heap: hasVar('heap', 'size') || hasFn('heapify', 'insertheap', 'heapinsert'),
    matrix: /\b(?:int|long|short|float|double)\s+[A-Za-z_]\w*\s*\[\s*\d+\s*\]\s*\[\s*\d+\s*\]/.test(clean),
    array: /\b(?:int|long|short|float|double)\s+[A-Za-z_]\w*\s*\[\s*\d+\s*\]/.test(clean),
  }
}

function defaultFieldsForStruct(structs, typeName, layoutHint) {
  const def = structs.get(typeName)
  if (!def) {
    return [
      { name: 'value', value: intValue(0) },
      { name: 'next', value: nullValue() },
    ]
  }

  return def.fields.map(field => {
    if (field.pointer) return { name: field.name, value: nullValue() }
    if (/float|double/i.test(field.type)) return { name: field.name, value: floatValue(0) }
    return { name: field.name, value: intValue(0) }
  }).map(field => {
    if (layoutHint) return field
    return field
  })
}

function setField(obj, name, value) {
  const field = obj.fields.find(f => f.name === name)
  if (field) field.value = value
  else obj.fields.push({ name, value })
}

function getField(obj, name) {
  return obj.fields.find(f => f.name === name)?.value
}

function makeState(code, layoutHint, title) {
  const state = {
    code,
    title,
    layoutHint,
    trace: [],
    stack: {},
    heap: {},
    stdout: '',
  }

  state.step = (line, description, funcName = 'main', event = 'step_line') => {
    state.trace.push({
      line,
      event,
      funcName,
      description,
      stack: clone(state.stack),
      heap: clone(state.heap),
      stdout: state.stdout,
    })
  }

  state.finish = () => ({
    code: state.code,
    title: state.title,
    layoutHint: state.layoutHint,
    trace: state.trace.length > 0 ? state.trace : [{
      line: 1,
      event: 'step_line',
      funcName: 'main',
      description: '已读取代码，但暂未识别出可视化数据结构。',
      stack: clone(state.stack),
      heap: clone(state.heap),
      stdout: state.stdout,
    }],
  })

  return state
}

function parseArrayDeclarations(lines) {
  const declarations = []
  const re = /\b(int|long|short|float|double)\s+([A-Za-z_]\w*)\s*((?:\[\s*\d*\s*\])+)\s*(?:=\s*([^;]+))?;/
  for (const { text, line } of lines) {
    const m = text.match(re)
    if (!m) continue
    const dims = [...m[3].matchAll(/\[\s*(\d*)\s*\]/g)].map(d => Number(d[1] || 0))
    const values = parseNumbers(m[4] || '')
    declarations.push({ line, baseType: m[1], name: m[2], dims, values })
  }
  return declarations
}

function cNumberToVariable(baseType, raw) {
  return /float|double/i.test(baseType) ? floatValue(raw) : intValue(raw)
}

function buildArrayVariable(decl) {
  const base = decl.baseType
  if (decl.dims.length >= 2) {
    const rows = decl.dims[0] || 0
    const cols = decl.dims[1] || 0
    const elements = []
    let cursor = 0
    for (let r = 0; r < rows; r++) {
      const row = []
      for (let c = 0; c < cols; c++) {
        row.push(cNumberToVariable(base, decl.values[cursor++] || '0'))
      }
      elements.push(arrayValue(`${base}[${cols}]`, row))
    }
    return arrayValue(`${base}[${rows}][${cols}]`, elements)
  }

  const size = decl.dims[0] || decl.values.length
  const elements = Array.from({ length: size }, (_, i) => cNumberToVariable(base, decl.values[i] || '0'))
  return arrayValue(`${base}[${size}]`, elements)
}

function assignArrayCell(arrayVar, indices, rawValue) {
  if (!arrayVar || arrayVar.kind !== 'array') return false
  if (indices.length === 1) {
    const idx = indices[0]
    if (idx >= 0 && idx < arrayVar.elements.length) {
      arrayVar.elements[idx] = numericValue(rawValue)
      return true
    }
  }
  if (indices.length >= 2) {
    const row = arrayVar.elements[indices[0]]
    if (row?.kind === 'array' && indices[1] >= 0 && indices[1] < row.elements.length) {
      row.elements[indices[1]] = numericValue(rawValue)
      return true
    }
  }
  return false
}

function buildArrayTrace(code) {
  const lines = sourceLines(code)
  const declarations = parseArrayDeclarations(lines)
  if (declarations.length === 0) return null

  const isMatrix = declarations.some(d => d.dims.length >= 2)
  const primary = declarations.find(d => d.dims.length >= 2) || declarations[0]
  const state = makeState(
    code,
    isMatrix ? 'matrix_grid' : 'array_horizontal',
    isMatrix ? '识别为：矩阵 / 二维数组' : '识别为：数组'
  )

  for (const decl of declarations) {
    state.stack[decl.name] = buildArrayVariable(decl)
    if (decl.name === primary.name) {
      state.step(decl.line, `声明并初始化 ${decl.name}`)
    }
  }

  for (const { text, line } of sourceStatements(code)) {
    const assign = text.match(/\b([A-Za-z_]\w*)\s*((?:\[\s*\d+\s*\])+)\s*=\s*([-+]?\d+(?:\.\d+)?)\s*;/)
    if (!assign) continue
    const indices = [...assign[2].matchAll(/\[\s*(\d+)\s*\]/g)].map(m => Number(m[1]))
    if (assignArrayCell(state.stack[assign[1]], indices, assign[3])) {
      const label = indices.map(i => `[${i}]`).join('')
      state.step(line, `更新 ${assign[1]}${label} = ${assign[3]}`)
    }
  }

  return state.finish()
}

function findNumericCalls(code, names) {
  const calls = []
  const lines = sourceStatements(code)
  const namePattern = names.join('|')
  const re = new RegExp(`\\b(${namePattern})\\s*\\(([^)]*)\\)\\s*;`)
  for (const { text, line } of lines) {
    if (/^\s*(?:void|int|long|short|float|double|bool|char|[A-Za-z_]\w*\s*\*?)\s+[A-Za-z_]\w*\s*\([^)]*\)\s*\{?/.test(text)) {
      continue
    }
    const m = text.match(re)
    if (!m) continue
    const nums = parseNumbers(m[2])
    if (nums.length > 0) calls.push({ name: m[1], value: Number(nums[nums.length - 1]), line })
  }
  return calls
}

function buildStackTrace(code) {
  if (!/\btop\b/.test(code) || !/\bstack\s*\[/.test(code)) return null
  const decl = parseArrayDeclarations(sourceLines(code)).find(d => d.name === 'stack')
  const capacity = decl?.dims[0] || 10
  const state = makeState(code, 'stack_vertical', '识别为：栈')
  state.stack.stack = arrayValue(`int[${capacity}]`, Array.from({ length: capacity }, () => intValue(0)))
  state.stack.top = intValue(-1)

  const calls = findNumericCalls(code, ['push'])
  if (calls.length === 0) {
    return null
  }

  state.step(calls[0].line, '栈初始化，top = -1')
  for (const call of calls) {
    const top = state.stack.top.value + 1
    if (top < capacity) {
      state.stack.top = intValue(top)
      state.stack.stack.elements[top] = intValue(call.value)
      state.stack.val = intValue(call.value)
      state.step(call.line, `push(${call.value})：top = ${top}，stack[${top}] = ${call.value}`, 'push')
      delete state.stack.val
    }
  }

  for (const { text, line } of sourceStatements(code)) {
    if (!/\bpop\s*\(/.test(text)) continue
    const top = state.stack.top.value
    const value = top >= 0 ? state.stack.stack.elements[top].value : 0
    state.stack.top = intValue(top - 1)
    state.stack.x = intValue(value)
    state.step(line, `pop()：取出 ${value}，top = ${top - 1}`, 'pop')
  }

  return state.finish()
}

function buildQueueTrace(code) {
  if (!/\bfront\b/.test(code) || !/\brear\b/.test(code)) return null
  const decl = parseArrayDeclarations(sourceLines(code)).find(d => d.name === 'queue')
  if (!decl) return null
  const capacity = decl.dims[0] || 10
  const state = makeState(code, 'queue_horizontal', '识别为：队列')
  state.stack.queue = arrayValue(`int[${capacity}]`, Array.from({ length: capacity }, () => intValue(0)))
  state.stack.front = intValue(0)
  state.stack.rear = intValue(0)
  state.step(decl.line, '队列初始化，front = 0，rear = 0')

  for (const call of findNumericCalls(code, ['enqueue', 'push'])) {
    const rear = state.stack.rear.value
    if (rear < capacity) {
      state.stack.queue.elements[rear] = intValue(call.value)
      state.stack.rear = intValue(rear + 1)
      state.step(call.line, `enqueue(${call.value})：写入 queue[${rear}]，rear = ${rear + 1}`, 'enqueue')
    }
  }

  for (const { text, line } of sourceStatements(code)) {
    if (!/\bdequeue\s*\(/.test(text)) continue
    const front = state.stack.front.value
    const rear = state.stack.rear.value
    if (front < rear) {
      const value = state.stack.queue.elements[front].value
      state.stack.front = intValue(front + 1)
      state.step(line, `dequeue()：取出 ${value}，front = ${front + 1}`, 'dequeue')
    }
  }

  return state.finish()
}

function buildHeapTrace(code) {
  if (!/\bheap\s*\[/.test(code)) return null
  const calls = findNumericCalls(code, ['insertHeap', 'heapInsert', 'insert'])
  if (calls.length === 0) return null
  const decl = parseArrayDeclarations(sourceLines(code)).find(d => d.name === 'heap')
  const capacity = decl?.dims[0] || Math.max(10, calls.length)
  const state = makeState(code, 'tree_top_down', '识别为：堆')
  state.stack.heap = arrayValue(`int[${capacity}]`, Array.from({ length: capacity }, () => intValue(0)))
  state.stack.size = intValue(0)

  for (const call of calls) {
    let idx = state.stack.size.value
    state.stack.heap.elements[idx] = intValue(call.value)
    state.stack.size = intValue(idx + 1)
    while (idx > 0) {
      const parent = Math.floor((idx - 1) / 2)
      if (state.stack.heap.elements[parent].value <= state.stack.heap.elements[idx].value) break
      const tmp = state.stack.heap.elements[parent]
      state.stack.heap.elements[parent] = state.stack.heap.elements[idx]
      state.stack.heap.elements[idx] = tmp
      idx = parent
    }
    state.step(call.line, `插入 ${call.value} 并维护最小堆`, call.name)
  }

  return state.finish()
}

function buildLinkedListTrace(code) {
  const structs = parseStructs(code)
  const nodeStruct = [...structs.values()].find(s => s.fields.some(f => f.name === 'next'))
  if (!nodeStruct) return null
  const calls = findNumericCalls(code, ['insert', 'append', 'push_back', 'addNode'])
  if (calls.length === 0) return null

  const isDoubly = nodeStruct.fields.some(f => f.name === 'prev')
  const typeName = nodeStruct.name
  const state = makeState(code, 'linked_list_horizontal', isDoubly ? '识别为：双向链表' : '识别为：单向链表')
  state.stack.head = pointerValue(typeName, null)
  let tailId = null
  let nextId = 1001

  state.step(calls[0].line, '链表初始化，head = NULL')
  for (const call of calls) {
    const id = nextId++
    const fields = defaultFieldsForStruct(structs, typeName)
    const obj = { id, typeName, layoutHint: 'linked_list_node', fields }
    setField(obj, 'value', intValue(call.value))
    if (!getField(obj, 'next')) setField(obj, 'next', nullValue())
    if (isDoubly && !getField(obj, 'prev')) setField(obj, 'prev', tailId ? pointerValue(typeName, tailId) : nullValue())
    state.heap[id] = obj
    state.stack.new_node = pointerValue(typeName, id)
    state.step(call.line, `创建新节点 value = ${call.value}`, call.name)

    if (tailId === null) {
      state.stack.head = pointerValue(typeName, id)
      state.step(call.line, `head 指向第一个节点 ${call.value}`, call.name)
    } else {
      setField(state.heap[tailId], 'next', pointerValue(typeName, id))
      if (isDoubly) setField(state.heap[id], 'prev', pointerValue(typeName, tailId))
      state.stack.cur = pointerValue(typeName, tailId)
      state.step(call.line, `将 ${call.value} 链接到链表尾部`, call.name)
      delete state.stack.cur
    }
    tailId = id
    delete state.stack.new_node
  }

  return state.finish()
}

function buildTreeTrace(code) {
  const structs = parseStructs(code)
  const treeStruct = [...structs.values()].find(s => (
    s.fields.some(f => f.name === 'left') && s.fields.some(f => f.name === 'right')
  ))
  if (!treeStruct && !/\binsert\s*\(/.test(code)) return null

  const typeName = treeStruct?.name || 'TreeNode'
  const state = makeState(code, 'tree_top_down', /BST|search|insert/i.test(code) ? '识别为：二叉搜索树' : '识别为：二叉树')
  const paths = new Map()
  let nextId = 3001

  function createNode(value, line, path) {
    const id = nextId++
    const fields = defaultFieldsForStruct(structs, typeName, 'tree_top_down')
    const obj = { id, typeName, layoutHint: 'tree_top_down', fields }
    setField(obj, 'value', intValue(value))
    if (!getField(obj, 'left')) setField(obj, 'left', nullValue())
    if (!getField(obj, 'right')) setField(obj, 'right', nullValue())
    state.heap[id] = obj
    paths.set(path, id)
    if (path === 'root') {
      state.stack.root = pointerValue(typeName, id)
      state.step(line, `创建根节点 root = ${value}`)
      return id
    }
    const bits = path.split('.')
    const field = bits.pop()
    const parentId = paths.get(bits.join('.'))
    if (parentId) setField(state.heap[parentId], field, pointerValue(typeName, id))
    state.step(line, `创建节点 ${value}，挂到 ${bits.join('.')} 的 ${field}`)
    return id
  }

  for (const { text, line } of sourceStatements(code)) {
    const direct = text.match(/\b(root(?:->(?:left|right))*)\s*=\s*(?:createNode|newNode|makeNode)\s*\(\s*([-+]?\d+)\s*\)\s*;/)
    if (direct) {
      const path = direct[1].replace(/->/g, '.')
      createNode(Number(direct[2]), line, path)
    }
  }

  const bstCalls = findNumericCalls(code, ['insert', 'insertNode', 'insertBST'])
  if (state.trace.length === 0 && bstCalls.length > 0) {
    function insertBst(value, line) {
      if (!paths.has('root')) {
        createNode(value, line, 'root')
        return
      }
      let curPath = 'root'
      while (true) {
        const cur = state.heap[paths.get(curPath)]
        const curValue = getField(cur, 'value').value
        const dir = value < curValue ? 'left' : 'right'
        const child = getField(cur, dir)
        if (child?.kind === 'pointer' && child.targetId !== null) {
          curPath = `${curPath}.${dir}`
        } else {
          createNode(value, line, `${curPath}.${dir}`)
          return
        }
      }
    }
    for (const call of bstCalls) insertBst(call.value, call.line)
  }

  return state.trace.length > 0 ? state.finish() : null
}

function buildGraphTrace(code) {
  if (!/\bGNode\b/.test(code) && !/\badj\b/.test(code)) return null
  const lines = sourceLines(code)
  const state = makeState(code, 'graph_force', '识别为：图（邻接表）')
  const nodeDecl = lines.find(l => /\b[A-Za-z_]\w*\s+nodes\s*\[\s*\d+\s*\]\s*;/.test(l.text))
  const count = nodeDecl ? Number(nodeDecl.text.match(/\[\s*(\d+)\s*\]/)?.[1] || 0) : 0
  if (count <= 0) return null

  const nodes = Array.from({ length: count }, (_, i) => structValue('GNode', [
    { name: 'id', value: intValue(i) },
    { name: 'value', value: intValue(i) },
    { name: 'adj', value: nullValue() },
  ]))
  state.stack.nodes = arrayValue(`GNode[${count}]`, nodes)
  state.step(nodeDecl.line, `声明 ${count} 个图节点`)

  const edgeNames = new Map()
  let nextId = 7001
  for (const { text, line } of sourceStatements(code)) {
    const nodeAssign = text.match(/\bnodes\s*\[\s*(\d+)\s*\]\.(id|value|adj)\s*=\s*([^;]+);/)
    if (nodeAssign) {
      const idx = Number(nodeAssign[1])
      const fieldName = nodeAssign[2]
      const raw = nodeAssign[3].trim()
      const node = state.stack.nodes.elements[idx]
      if (node) {
        if (fieldName === 'adj' && raw === 'NULL') {
          setField(node, 'adj', nullValue())
          continue
        }
        if (fieldName !== 'adj') {
          setField(node, fieldName, intValue(Number(raw) || 0))
          continue
        }
      }
    }

    const edgeDecl = text.match(/\bEdge\s*\*\s*([A-Za-z_]\w*)\s*=/)
    if (edgeDecl) {
      const name = edgeDecl[1]
      const id = nextId++
      edgeNames.set(name, id)
      state.heap[id] = {
        id,
        typeName: 'Edge',
        layoutHint: 'graph_force',
        fields: [
          { name: 'target', value: intValue(0) },
          { name: 'weight', value: intValue(1) },
          { name: 'next', value: nullValue() },
        ],
      }
    }

    for (const edgeAssign of text.matchAll(/\b([A-Za-z_]\w*)->(target|weight|next)\s*=\s*([^;]+?)(?=;|,\s*[A-Za-z_]\w*->|,\s*nodes|\s*$)/g)) {
      const id = edgeNames.get(edgeAssign[1])
      if (!id) continue
      const fieldName = edgeAssign[2]
      const raw = edgeAssign[3].trim()
      if (fieldName === 'next') {
        const sourceIdx = raw.match(/nodes\s*\[\s*(\d+)\s*\]\.adj/)
        if (sourceIdx) {
          const oldAdj = getField(state.stack.nodes.elements[Number(sourceIdx[1])], 'adj')
          setField(state.heap[id], 'next', oldAdj?.kind === 'pointer' ? oldAdj : nullValue())
        } else {
          setField(state.heap[id], 'next', nullValue())
        }
      } else {
        setField(state.heap[id], fieldName, intValue(Number(raw) || 0))
      }
    }

    const adjAssign = text.match(/\bnodes\s*\[\s*(\d+)\s*\]\.adj\s*=\s*([A-Za-z_]\w*)\s*;/)
    if (adjAssign) {
      const idx = Number(adjAssign[1])
      const edgeName = adjAssign[2]
      const edgeId = edgeNames.get(edgeName)
      if (edgeId) {
        setField(state.stack.nodes.elements[idx], 'adj', pointerValue('Edge', edgeId))
        const target = getField(state.heap[edgeId], 'target')?.value ?? '?'
        const weight = getField(state.heap[edgeId], 'weight')?.value ?? 1
        state.step(line, `添加边 ${idx} -> ${target}，权重 ${weight}`)
      }
    }
  }

  return state.trace.length > 1 ? state.finish() : null
}

function inferLayout(trace) {
  const meaningful = trace.trace.filter(step => (
    Object.keys(step.stack || {}).length > 0 || Object.keys(step.heap || {}).length > 0
  ))
  const last = meaningful[meaningful.length - 1] || trace.trace[trace.trace.length - 1]
  const stackValues = Object.values(last.stack)
  const heapValues = Object.values(last.heap)
  if (stackValues.some(v => v.kind === 'array' && v.typeName.startsWith('GNode'))) return 'graph_force'
  if (last.stack.heap?.kind === 'array' && last.stack.size?.kind === 'int') return 'tree_top_down'
  if (last.stack.stack?.kind === 'array' && last.stack.top?.kind === 'int') return 'stack_vertical'
  if (last.stack.queue?.kind === 'array' && last.stack.front && last.stack.rear) return 'queue_horizontal'
  if (last.stack.table?.kind === 'array') return 'hash_table_grid'
  if (
    stackValues.some(v => v.kind === 'array' && /\*/.test(v.typeName || '')) &&
    heapValues.some(o => (
      o.fields?.some(f => f.name === 'key') &&
      o.fields?.some(f => f.name === 'value') &&
      o.fields?.some(f => f.name === 'next')
    ))
  ) return 'hash_table_grid'
  if (stackValues.some(v => v.kind === 'array' && v.elements?.some(e => e.kind === 'array'))) return 'matrix_grid'
  if (heapValues.some(o => o.fields?.some(f => f.name === 'left') && o.fields?.some(f => f.name === 'right'))) return 'tree_top_down'
  if (heapValues.some(o => o.fields?.some(f => f.name === 'next'))) return 'linked_list_horizontal'
  if (stackValues.some(v => v.kind === 'array')) return 'array_horizontal'
  return 'linked_list_horizontal'
}

function terminateProcess(child) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).unref()
    return
  }
  child.kill('SIGKILL')
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let finished = false
    const settle = (callback, value) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      callback(value)
    }
    const timeout = setTimeout(() => {
      terminateProcess(child)
      settle(reject, new Error(`${command} 执行超时。`))
    }, options.timeoutMs || 10000)
    child.stdout?.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr?.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', err => {
      settle(reject, err)
    })
    child.on('close', code => {
      settle(resolve, { code, stdout, stderr })
    })
  })
}

function createGdbTraceScript({ sourcePath = '', workspaceRoot = '', outputPath, args = [] }) {
  const escapedSource = JSON.stringify(sourcePath.replace(/\\/g, '/'))
  const escapedWorkspaceRoot = JSON.stringify(workspaceRoot.replace(/\\/g, '/'))
  const escapedOutput = JSON.stringify(outputPath.replace(/\\/g, '/'))
  const escapedArgs = JSON.stringify(args.map(String))
  return `
import gdb
import json
import re
import os
import shlex

SOURCE = ${escapedSource}
WORKSPACE_ROOT = ${escapedWorkspaceRoot}
OUT = ${escapedOutput}
ARGS = ${escapedArgs}
MAX_STEPS = 420
MAX_DEPTH = 8
MAX_ARRAY = 80

trace = []
heap = {}
addr_to_id = {}
next_id = 1001
stdout_text = ""

def next_obj_id(addr):
    global next_id
    key = int(addr)
    if key not in addr_to_id:
        addr_to_id[key] = next_id
        next_id += 1
    return addr_to_id[key]

def normalized_path(value):
    if not value:
        return ''
    return os.path.normcase(os.path.normpath(str(value))).replace(chr(92), '/')

SOURCE = normalized_path(SOURCE)
WORKSPACE_ROOT = normalized_path(WORKSPACE_ROOT)

def is_user_path(value):
    path = normalized_path(value)
    if not path:
        return False
    if SOURCE:
        return path == SOURCE
    if not WORKSPACE_ROOT:
        return False
    return path == WORKSPACE_ROOT or path.startswith(WORKSPACE_ROOT.rstrip('/') + '/')

def type_name(t):
    try:
        return str(t.strip_typedefs())
    except Exception:
        return str(t)

def clean_type(t):
    s = type_name(t)
    return re.sub(r'^(struct|class)\\\\s+', '', s)

def primitive(kind, value):
    try:
        if kind == 'float':
            return {'kind': 'float', 'value': float(value)}
        if kind == 'bool':
            return {'kind': 'bool', 'value': bool(value)}
        if kind == 'char':
            return {'kind': 'char', 'value': str(value)}
        return {'kind': 'int', 'value': int(value)}
    except Exception:
        return {'kind': 'int', 'value': 0}

def is_null_ptr(v):
    try:
        return int(v) == 0
    except Exception:
        return False

def value_to_json(v, depth=0):
    if depth > MAX_DEPTH:
        return {'kind': 'int', 'value': 0}
    try:
        t = v.type.strip_typedefs()
        code = t.code
    except Exception:
        return {'kind': 'int', 'value': 0}

    if code == gdb.TYPE_CODE_PTR:
        target_type = clean_type(t.target())
        if is_null_ptr(v):
            return {'kind': 'pointer', 'targetType': target_type, 'targetId': None}
        obj_id = next_obj_id(int(v))
        try:
            obj = v.dereference()
            heap[str(obj_id)] = heap_object(obj_id, target_type, obj, depth + 1)
        except Exception:
            pass
        return {'kind': 'pointer', 'targetType': target_type, 'targetId': obj_id}

    if code == gdb.TYPE_CODE_ARRAY:
        try:
            low, high = t.range()
            count = min(int(high - low + 1), MAX_ARRAY)
            elements = [value_to_json(v[i + low], depth + 1) for i in range(count)]
        except Exception:
            elements = []
        return {'kind': 'array', 'typeName': type_name(t), 'elements': elements}

    if code == gdb.TYPE_CODE_STRUCT or code == gdb.TYPE_CODE_UNION:
        fields = []
        for f in t.fields():
            if not f.name:
                continue
            try:
                fields.append({'name': f.name, 'value': value_to_json(v[f.name], depth + 1)})
            except Exception:
                pass
        return {'kind': 'struct', 'typeName': clean_type(t), 'fields': fields}

    if code == gdb.TYPE_CODE_INT:
        if str(t) == 'bool':
            return primitive('bool', v)
        if str(t) == 'char' or str(t).endswith(' char'):
            try:
                return {'kind': 'char', 'value': chr(int(v))}
            except Exception:
                return {'kind': 'char', 'value': str(v)}
        return primitive('int', v)

    if code == gdb.TYPE_CODE_FLT:
        return primitive('float', v)

    if code == gdb.TYPE_CODE_BOOL:
        return primitive('bool', v)

    return {'kind': 'int', 'value': 0}

def heap_object(obj_id, tname, v, depth):
    if depth > MAX_DEPTH:
        return {'id': obj_id, 'typeName': tname, 'fields': []}
    try:
        t = v.type.strip_typedefs()
        fields = []
        if t.code == gdb.TYPE_CODE_STRUCT or t.code == gdb.TYPE_CODE_UNION:
            for f in t.fields():
                if not f.name:
                    continue
                try:
                    fields.append({'name': f.name, 'value': value_to_json(v[f.name], depth + 1)})
                except Exception:
                    pass
        else:
            fields.append({'name': 'value', 'value': value_to_json(v, depth + 1)})
        return {'id': obj_id, 'typeName': tname, 'fields': fields}
    except Exception:
        return {'id': obj_id, 'typeName': tname, 'fields': []}

def symbol_decl_line(sym):
    try:
        return int(sym.line)
    except Exception:
        return None

def frame_vars(frame, current_line=None):
    stack = {}
    try:
        block = frame.block()
        seen = set()
        while block:
            for sym in block:
                if not sym.name or sym.name in seen:
                    continue
                if not (sym.is_variable or sym.is_argument):
                    continue
                if current_line is not None and sym.is_variable and not sym.is_argument and symbol_decl_line(sym) == current_line:
                    continue
                seen.add(sym.name)
                try:
                    stack[sym.name] = value_to_json(sym.value(frame), 0)
                except Exception:
                    pass
            block = block.superblock
    except Exception:
        pass
    return stack

def selected_frame_vars():
    try:
        frame = gdb.selected_frame()
        return frame_vars(frame, current_location())
    except Exception:
        return {}

def user_call_stack_vars():
    stack = {}
    try:
        selected = gdb.selected_frame()
        selected_name = selected.name() or 'frame'
        frame = selected
        while frame:
            try:
                sal = frame.find_sal()
                if not sal or not sal.symtab:
                    frame = frame.older()
                    continue
                if not is_user_path(sal.symtab.fullname()):
                    frame = frame.older()
                    continue
                name = frame.name() or 'frame'
                vars = frame_vars(frame, int(sal.line or 0))
                for key, value in vars.items():
                    if name == selected_name and key not in stack:
                        stack[key] = value
                    scoped_key = '%s.%s' % (name, key)
                    if scoped_key not in stack:
                        stack[scoped_key] = value
            except Exception:
                pass
            frame = frame.older()
    except Exception:
        pass
    return stack

def current_location():
    try:
        sal = gdb.selected_frame().find_sal()
        return int(sal.line or 1)
    except Exception:
        return 1

def current_source_path():
    try:
        sal = gdb.selected_frame().find_sal()
        if sal and sal.symtab:
            return normalized_path(sal.symtab.fullname())
    except Exception:
        pass
    return ''

def in_user_source():
    return is_user_path(current_source_path())

def current_func():
    try:
        return gdb.selected_frame().name() or 'main'
    except Exception:
        return 'main'

def global_vars():
    stack = {}
    try:
        block = gdb.lookup_global_symbol('main').symtab.global_block()
        for sym in block:
            if not sym.name or sym.name.startswith('_'):
                continue
            if not (sym.is_variable or sym.is_constant):
                continue
            try:
                stack[sym.name] = value_to_json(sym.value(), 0)
            except Exception:
                pass
    except Exception:
        pass
    return stack

def snapshot(event='step_line'):
    global heap
    if not in_user_source():
        return
    heap = {}
    stack = global_vars()
    stack.update(user_call_stack_vars())
    line = current_location()
    trace.append({
        'line': line,
        'sourcePath': current_source_path(),
        'event': event,
        'funcName': current_func(),
        'description': 'GDB trace: line %s' % line,
        'stack': stack,
        'heap': heap.copy(),
        'stdout': stdout_text,
    })

def advance_user_step():
    try:
        gdb.execute('step')
    except gdb.error:
        return False

    guard = 0
    while not in_user_source() and guard < 120:
        guard += 1
        try:
            gdb.execute('finish')
        except gdb.error:
            try:
                gdb.execute('step')
            except gdb.error:
                return False
    return in_user_source()

try:
    gdb.execute('set pagination off')
    gdb.execute('set confirm off')
    gdb.execute('set print pretty off')
    if ARGS:
        gdb.execute('set args ' + ' '.join(shlex.quote(arg) for arg in ARGS))
    gdb.execute('break main')
    gdb.execute('run')
    if advance_user_step():
        snapshot('call')
    for _ in range(MAX_STEPS - 1):
        if not advance_user_step():
            break
        snapshot('step_line')
        if not in_user_source() or (current_func() == 'main' and current_location() <= 0):
            break
except Exception as exc:
    trace.append({
        'line': 1,
        'sourcePath': '',
        'event': 'exception',
        'funcName': 'gdb',
        'description': str(exc),
        'stack': {},
        'heap': {},
        'stdout': stdout_text,
    })

with open(OUT, 'w', encoding='utf-8') as f:
    json.dump({'trace': trace}, f, ensure_ascii=False)
`
}

function normalizeExecutedTrace(code, rawTrace, { mode = 'snippet', titlePrefix = '真实执行追踪' } = {}) {
  const mappedTrace = (rawTrace.trace || [])
    .filter(step => step && step.stack && step.heap && step.line > 0)
    .map(step => ({
      line: step.line,
      sourcePath: typeof step.sourcePath === 'string' && step.sourcePath ? step.sourcePath : undefined,
      event: step.event === 'call' ? 'call' : step.event === 'exception' ? 'exception' : 'step_line',
      funcName: step.funcName || 'main',
      description: step.description || `执行到第 ${step.line} 行`,
      stack: step.stack || {},
      heap: step.heap || {},
      stdout: step.stdout || '',
    }))
  const trace = code ? hideUninitializedAllocatedFields(code, mappedTrace) : mappedTrace

  const codeTrace = {
    code,
    mode,
    title: titlePrefix,
    layoutHint: 'linked_list_horizontal',
    trace: trace.length > 0 ? trace : [{
      line: 1,
      event: 'step_line',
      funcName: 'main',
      description: '程序已执行，但未捕获到可展示变量。',
      stack: {},
      heap: {},
      stdout: '',
    }],
  }
  codeTrace.layoutHint = inferLayout(codeTrace)
  codeTrace.title = `${titlePrefix} · ${layoutTitle(codeTrace.layoutHint)}`
  return codeTrace
}

function layoutTitle(layoutHint) {
  switch (layoutHint) {
    case 'array_horizontal': return '数组'
    case 'matrix_grid': return '矩阵'
    case 'linked_list_horizontal': return '链表 / 指针对象'
    case 'tree_top_down': return '树 / 堆'
    case 'graph_force': return '图'
    case 'stack_vertical': return '栈'
    case 'queue_horizontal': return '队列'
    case 'hash_table_grid': return '哈希表'
    default: return '未知结构'
  }
}

function normalizeNullPointersInHeap(trace) {
  for (const step of trace.trace) {
    for (const obj of Object.values(step.heap || {})) {
      for (const field of obj.fields || []) {
        if (field.value?.kind === 'pointer' && field.value.targetId === null) {
          field.value = nullValue()
        }
      }
    }
  }
  return trace
}

function hasUsefulRuntimeTrace(trace) {
  return trace.trace.some(step => (
    Object.keys(step.stack || {}).length > 0 || Object.keys(step.heap || {}).length > 0
  ))
}

function findFullWidthPunctuationInCode(code) {
  const replacements = new Map([
    ['；', ';'],
    ['，', ','],
    ['（', '('],
    ['）', ')'],
    ['｛', '{'],
    ['｝', '}'],
    ['［', '['],
    ['］', ']'],
    ['“', '"'],
    ['”', '"'],
    ['‘', "'"],
    ['’', "'"],
  ])

  for (const { text, line } of sourceLines(code)) {
    let quote = null
    let escaped = false
    const codePart = text.replace(/\/\/.*$/, '')
    for (let i = 0; i < codePart.length; i++) {
      const ch = codePart[i]
      if (quote) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === quote) {
          quote = null
        }
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (replacements.has(ch)) {
        return { ch, replacement: replacements.get(ch), line, column: i + 1 }
      }
    }
  }

  return null
}

function assertNoFullWidthPunctuation(code) {
  const hit = findFullWidthPunctuationInCode(code)
  if (!hit) return
  throw new Error(`检测到中文全角符号 "${hit.ch}"（第 ${hit.line} 行，第 ${hit.column} 列）。C/C++ 代码里请改成英文半角符号 "${hit.replacement}"。`)
}

function collectPointerFieldInitialization(code) {
  const records = []
  const allocations = new Map()
  let currentFunc = 'global'
  let pendingFunc = null
  let braceDepth = 0

  for (const { text, line } of sourceLines(code)) {
    const clean = text.replace(/\/\/.*$/, '')
    const funcMatch = clean.match(/^\s*(?:[\w:<>~]+\s+)+[*&\s]*([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|$)/)
    if (funcMatch && !['if', 'for', 'while', 'switch'].includes(funcMatch[1])) {
      pendingFunc = funcMatch[1]
      if (clean.includes('{')) {
        currentFunc = pendingFunc
        pendingFunc = null
      }
    } else if (pendingFunc && clean.includes('{')) {
      currentFunc = pendingFunc
      pendingFunc = null
    }

    const allocMatch = clean.match(/\b([A-Za-z_]\w*)\s*=\s*(?:\([^)]*\)\s*)?(?:malloc\s*\(|calloc\s*\(|new\s+[A-Za-z_]\w*)/)
    if (allocMatch) {
      allocations.set(`${currentFunc}.${allocMatch[1]}`, line)
    }

    for (const match of clean.matchAll(/\b([A-Za-z_]\w*)\s*->\s*([A-Za-z_]\w*)\s*=/g)) {
      const key = `${currentFunc}.${match[1]}`
      const allocationLine = allocations.get(key)
      if (allocationLine !== undefined && allocationLine < line) {
        records.push({
          funcName: currentFunc,
          pointerName: match[1],
          fieldName: match[2],
          allocationLine,
          assignmentLine: line,
        })
      }
    }

    braceDepth += (clean.match(/\{/g) || []).length
    braceDepth -= (clean.match(/\}/g) || []).length
    if (braceDepth <= 0) {
      currentFunc = 'global'
      braceDepth = 0
    }
  }

  return records
}

const COMMON_UNINITIALIZED_INT_VALUES = new Set([
  -1163005939, // 0xBAADF00D
  -858993460, // 0xCCCCCCCC
  -842150451, // 0xCDCDCDCD
  -572662307, // 0xDDDDDDDD
])

function hideKnownUninitializedScalarValues(trace) {
  for (const step of trace) {
    for (const obj of Object.values(step.heap || {})) {
      for (const field of obj.fields || []) {
        if (field.value?.kind === 'int' && COMMON_UNINITIALIZED_INT_VALUES.has(field.value.value)) {
          field.value = { kind: 'uninitialized' }
        }
      }
    }
  }
  return trace
}

function hideUninitializedAllocatedFields(code, trace) {
  const fieldInitializations = collectPointerFieldInitialization(code)
  hideKnownUninitializedScalarValues(trace)
  if (fieldInitializations.length === 0) return trace

  for (const step of trace) {
    for (const init of fieldInitializations) {
      if (step.funcName !== init.funcName) continue
      if (!(step.line > init.allocationLine && step.line <= init.assignmentLine)) continue

      const ptr = step.stack?.[init.pointerName] || step.stack?.[`${init.funcName}.${init.pointerName}`]
      if (!ptr || ptr.kind !== 'pointer' || ptr.targetId === null) continue

      const obj = step.heap?.[ptr.targetId] || step.heap?.[String(ptr.targetId)]
      const field = obj?.fields?.find(item => item.name === init.fieldName)
      if (field) field.value = { kind: 'uninitialized' }
    }
  }

  return trace
}

async function analyzeCodeByExecution(code) {
  const workDir = await mkdtemp(join(tmpdir(), 'visual4code-'))
  const sourcePath = join(workDir, 'main.cpp')
  const exePath = join(workDir, 'main.exe')
  const gdbScriptPath = join(workDir, 'trace.py')
  const outPath = join(workDir, 'trace.json')
  try {
    await writeFile(sourcePath, code, 'utf8')
    const compile = await runCommand('g++', [
      '-std=c++17',
      '-g',
      '-O0',
      '-fno-eliminate-unused-debug-symbols',
      sourcePath,
      '-o',
      exePath,
    ], { cwd: workDir, timeoutMs: 15000 })
    if (compile.code !== 0) {
      throw new Error(`编译失败：${compile.stderr || compile.stdout}`)
    }

    await writeFile(gdbScriptPath, createGdbTraceScript({ sourcePath, outputPath: outPath }), 'utf8')
    const debug = await runCommand('gdb', [
      '--batch',
      '-q',
      exePath,
      '-x',
      gdbScriptPath,
    ], { cwd: workDir, timeoutMs: 25000 })
    if (debug.code !== 0) {
      throw new Error(`GDB 追踪失败：${debug.stderr || debug.stdout}`)
    }

    const raw = JSON.parse(await readFile(outPath, 'utf8'))
    return normalizeNullPointersInHeap(normalizeExecutedTrace(code, raw))
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

export async function analyzeProject({ workspaceRoot, executablePath, args = [] } = {}) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    throw new Error('项目分析需要工作区根目录。')
  }
  if (typeof executablePath !== 'string' || !executablePath.trim()) {
    throw new Error('项目分析需要已构建的可执行文件路径。')
  }
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
    throw new Error('项目运行参数必须是字符串数组。')
  }

  const projectRoot = resolve(workspaceRoot)
  const executable = resolve(projectRoot, executablePath)
  let executableInfo
  try {
    executableInfo = await stat(executable)
  } catch {
    throw new Error(`未找到项目可执行文件：${executable}`)
  }
  if (!executableInfo.isFile()) {
    throw new Error(`项目可执行文件不是普通文件：${executable}`)
  }

  const workDir = await mkdtemp(join(tmpdir(), 'visual4code-project-'))
  const gdbScriptPath = join(workDir, 'trace.py')
  const outPath = join(workDir, 'trace.json')
  try {
    await writeFile(gdbScriptPath, createGdbTraceScript({
      workspaceRoot: projectRoot,
      outputPath: outPath,
      args,
    }), 'utf8')
    const debug = await runCommand('gdb', [
      '--batch',
      '-q',
      executable,
      '-x',
      gdbScriptPath,
    ], { cwd: projectRoot, timeoutMs: 30000 })
    if (debug.code !== 0) {
      throw new Error(`GDB 项目追踪失败：${debug.stderr || debug.stdout}`)
    }

    const raw = JSON.parse(await readFile(outPath, 'utf8'))
    const capturedUserStep = (raw.trace || []).some(step => step?.sourcePath && step.event !== 'exception')
    if (!capturedUserStep) {
      throw new Error('GDB 未捕获到项目源文件的执行步骤。请确认可执行文件使用 -g -O0 构建，且包含 main 函数。')
    }
    return normalizeNullPointersInHeap(normalizeExecutedTrace('', raw, {
      mode: 'project',
      titlePrefix: '项目真实执行追踪',
    }))
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

function analyzeCodeBySemantics(code) {
  if (!code || !code.trim()) {
    throw new Error('请先粘贴需要可视化的 C/C++ 代码。')
  }

  const structs = parseStructs(code)
  const hints = semanticHints(code, structs)
  if (!hints.isCOrCpp) {
    throw new Error('当前后端仅支持 C/C++ 风格代码。请粘贴包含 main、struct、数组声明或 malloc/new 的 C/C++ 片段。')
  }

  const builders = []
  if (hints.graph) builders.push(buildGraphTrace)
  if (hints.heap) builders.push(buildHeapTrace)
  if (hints.queue) builders.push(buildQueueTrace)
  if (hints.stack) builders.push(buildStackTrace)
  if (hints.tree) builders.push(buildTreeTrace)
  if (hints.linkedList) builders.push(buildLinkedListTrace)
  if (hints.matrix || hints.array) builders.push(buildArrayTrace)
  builders.push(buildGraphTrace, buildHeapTrace, buildQueueTrace, buildStackTrace, buildTreeTrace, buildLinkedListTrace, buildArrayTrace)

  for (const builder of builders) {
    const trace = builder(code)
    if (trace) {
      trace.layoutHint = inferLayout(trace)
      return trace
    }
  }

  return makeState(code, 'linked_list_horizontal', '未识别出明确数据结构').finish()
}

export async function analyzeCode(code, options = {}) {
  if (!code || !code.trim()) {
    throw new Error('请先粘贴需要可视化的 C/C++ 代码。')
  }
  assertNoFullWidthPunctuation(code)

  const structs = parseStructs(code)
  const hints = semanticHints(code, structs)
  if (!hints.isCOrCpp) {
    throw new Error('当前后端仅支持 C/C++ 风格代码。请粘贴包含 main、struct、数组声明或 malloc/new 的 C/C++ 片段。')
  }

  if (options.mode !== 'semantic') {
    try {
      const runtimeTrace = await analyzeCodeByExecution(code)
      if (hasUsefulRuntimeTrace(runtimeTrace)) return runtimeTrace
    } catch (err) {
      if (options.mode === 'execution') throw err
    }
  }
  return analyzeCodeBySemantics(code)
}

export function createServer({ analyze = analyzeCode } = {}) {
  return http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/api/health') {
    jsonResponse(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && req.url === '/api/analyze') {
    try {
      const body = await readJsonBody(req)
      jsonResponse(res, 200, await analyze(String(body.code || '')))
    } catch (err) {
      jsonResponse(res, 400, { error: err instanceof Error ? err.message : '分析失败。' })
    }
    return
  }

  jsonResponse(res, 404, { error: 'Not found' })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer().listen(PORT, HOST, () => {
    console.log(`visual4code API listening on http://${HOST}:${PORT}`)
  })
}
