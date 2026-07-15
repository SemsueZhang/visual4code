/**
 * visual4code — JSON Trace 类型定义
 *
 * 参考 Python Tutor (opt-cpp-backend) 的 trace 格式设计，
 * 适配 C/C++ 数据结构可视化场景。
 */

// ===== 基本值类型 =====

/** 原始值类型 */
export type PrimitiveValue = number | string | boolean | null;

// ===== 变量表示（参考 Python Tutor 的 [type, value] 二元组） =====

/** [类型名, 值] */
export type CVariable =
  | CInt
  | CFloat
  | CChar
  | CBool
  | CNull
  | CUninitialized
  | CPointer
  | CStruct
  | CArray;

/** int */
export interface CInt {
  kind: 'int';
  value: number;
}

/** float / double */
export interface CFloat {
  kind: 'float';
  value: number;
}

/** char */
export interface CChar {
  kind: 'char';
  value: string;
}

/** bool */
export interface CBool {
  kind: 'bool';
  value: boolean;
}

/** NULL 指针 */
export interface CNull {
  kind: 'NULL';
}

/** 已分配但尚未写入的 C/C++ 字段 */
export interface CUninitialized {
  kind: 'uninitialized';
}

/** 指针 */
export interface CPointer {
  kind: 'pointer';
  /** 指向的类型名，如 "T_Node" */
  targetType: string;
  /** 指向的 heap 对象 id，为 null 时等价于 NULL */
  targetId: number | null;
}

/** 结构体 */
export interface CStruct {
  kind: 'struct';
  /** 结构体类型名，如 "T_Node" */
  typeName: string;
  /** 字段列表 */
  fields: CField[];
}

/** 结构体字段 */
export interface CField {
  name: string;
  value: CVariable;
}

/** 数组 */
export interface CArray {
  kind: 'array';
  /** 元素类型字符串，如 "int[5]" */
  typeName: string;
  /** 元素（可以是原始值或引用） */
  elements: CVariable[];
}

// ===== Heap 对象 =====

/** Heap 中的对象 */
export interface HeapObject {
  /** 地址 id（引用标识符） */
  id: number;
  /** 类型名 */
  typeName: string;
  /** 字段列表 */
  fields: CField[];
  /** 可选的布局提示 */
  layoutHint?: LayoutHint;
}

// ===== Trace 步骤 =====

/** 执行事件类型 */
export type TraceEvent = 'step_line' | 'call' | 'return' | 'exception';

/** 单个执行步骤的快照 */
export interface TraceStep {
  /** 当前执行行号 (1-based) */
  line: number;
  /** 当前执行的绝对源文件路径；单文件 trace 和内置演示可省略 */
  sourcePath?: string;
  /** 事件类型 */
  event: TraceEvent;
  /** 函数名 */
  funcName: string;
  /** 栈帧变量 */
  stack: Record<string, CVariable>;
  /** Heap 对象 (id → HeapObject) */
  heap: Record<number, HeapObject>;
  /** stdout 输出 */
  stdout: string;
  /** 可选的步骤描述 */
  description?: string;
}

// ===== 完整 Trace =====

/** 完整的代码执行追踪 */
export interface CodeTrace {
  /** 源代码 */
  code: string;
  /** 项目 trace 中参与执行的源文件内容，键为绝对路径 */
  sources?: Record<string, string>;
  /** trace 来源；缺省表示兼容旧版单文件 trace */
  mode?: 'snippet' | 'project';
  /** 执行步骤列表 */
  trace: TraceStep[];
  /** 布局提示，用于选择渲染器 */
  layoutHint?: LayoutHint;
  /** 数据结构标题 */
  title?: string;
}

// ===== 布局推断结果 =====

/** 数据结构类型枚举 */
export type DataStructureType =
  | 'linked_list'
  | 'doubly_linked_list'
  | 'binary_tree'
  | 'binary_search_tree'
  | 'graph'
  | 'array'
  | 'stack'
  | 'queue'
  | 'hash_table'
  | 'heap'
  | 'unknown';

/** 布局提示枚举 */
export type LayoutHint =
  | 'array_horizontal'
  | 'linked_list_horizontal'
  | 'tree_top_down'
  | 'graph_force'
  | 'matrix_grid'
  | 'stack_vertical'
  | 'queue_horizontal'
  | 'hash_table_grid';

/** 渲染器识别的节点 */
export interface VizNode {
  id: number;
  label: string;
  value: string;
  fields: Array<{ name: string; value: string }>;
}

/** 渲染器识别的边 */
export interface VizEdge {
  source: number;
  target: number | null;
  label?: string;
}
