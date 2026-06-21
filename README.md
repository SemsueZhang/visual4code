# Vue 3 + TypeScript + Vite

This template should help get you started developing with Vue 3 and TypeScript in Vite. The template uses Vue 3 `<script setup>` SFCs, check out the [script setup docs](https://v3.vuejs.org/api/sfc-script-setup.html#sfc-script-setup) to learn more.

Learn more about the recommended Project Setup and IDE Support in the [Vue Docs TypeScript Guide](https://vuejs.org/guide/typescript/overview.html#project-setup).

## Visual4Code local backend

The app now includes a local Node API for C/C++ code analysis and execution tracing.

```bash
npm run dev:api
npm run dev
```

The frontend proxies `/api/analyze` to `http://localhost:8787`. Paste C/C++ code in the left panel and click "分析代码" to generate a trace.

The right visualization panel includes an object selector. Leave it on "自动识别" to let Visual4Code choose the main structure, or pick a variable name such as `head`, `root`, `arr`, `nodes`, `stack` or `queue` to prioritize that object in the visualization.

When `g++` and `gdb` are available, the backend compiles the code with debug symbols and uses GDB to step into user-defined functions while skipping system/library internals. It captures stack variables, global variables, arrays, structs, pointers and heap objects step by step. It then infers a layout such as array, linked list, tree, graph, stack, queue or heap from the captured memory graph.

If compilation or GDB tracing fails, the backend falls back to semantic inference from C/C++ hints such as `struct` fields (`next`, `prev`, `left`, `right`, `adj`), function names (`push`, `pop`, `enqueue`, `dequeue`, `insertHeap`), variable names (`top`, `front`, `rear`, `heap`) and array dimensions.
