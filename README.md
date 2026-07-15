# Visual4Code

Visual4Code visualizes the runtime state of common C/C++ data structures. It is available as a browser application during development and as a VS Code extension command for the active editor.

## What it does

- Renders arrays, matrices, linked lists, trees, graphs, stacks, queues, hash tables, and heaps.
- Uses `g++` and `gdb` to capture user-code execution when both are available.
- Falls back to static semantic inference when runtime tracing is unavailable.
- Lets the user select a specific stack object for visualization across trace steps.
- Builds and traces trusted multi-file Make projects from VS Code.

## Requirements

- Node.js `^20.19.0 || >=22.12.0`
- `g++` and `gdb` are optional, but required for runtime tracing.
- VS Code `^1.90.0` is required for extension use.

## Development

```bash
npm ci
npm run dev:api
npm run dev
```

The Vite development server proxies `/api/analyze` to the local API at `http://127.0.0.1:8787`.

## Make project analysis in VS Code

Use `Visual for Code: Analyze Project` for a multi-file C/C++ project. Configure its build target in workspace settings; Visual4Code runs the build command, then traces the configured executable with GDB.

```json
{
  "visual4code.project.buildCommand": "make",
  "visual4code.project.workingDirectory": "${workspaceFolder}",
  "visual4code.project.executable": "${workspaceFolder}/build/app.exe",
  "visual4code.project.arguments": []
}
```

`executable` is required and must point to the program produced by the Make target. Build it with debug symbols and without optimization, for example `g++ -g -O0`. Project traces carry source paths so stepping can switch both the VS Code editor and the Webview code panel between source files.

## Verification and packaging

```bash
npm test
npm run build
npm pack --dry-run
```

`npm run build` generates `dist/`, which is explicitly included in the package manifest together with the VS Code extension host and local analyzer. This keeps the packaged extension self-contained.

## Security

The API listens on `127.0.0.1` by default. Runtime tracing compiles and runs submitted code with the current user's permissions, so it must not be exposed to an untrusted network. Project analysis is disabled in untrusted VS Code workspaces. Use semantic mode or an external sandbox when analyzing untrusted code.
