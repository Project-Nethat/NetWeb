# Readwire Web UI (`web/`)

Standalone, **zero-build** desktop-class Single Page Application (SPA) built with native ES modules and a **Workbench / Ribbon Architecture** locked to `100vw x 100vh`.

Like `bedrock/` and `bedcode/`, this module is completely independent: all communication with any backend goes strictly through swappable drivers in `src/drivers/`.

## Folder Layout

```text
web/
├── index.html                  # Fixed-viewport shell entry point
├── styles/
│   ├── tokens.css              # Palette, surface elevation, borders, radii, typography
│   ├── reset.css               # Base reset, 100vw x 100vh lock, slim scrollbars
│   ├── shell.css               # 4-zone grid: Menu Bar, Ribbon, Workspace, Status Bar
│   ├── menus.css               # Dropdowns, nested submenus, right-click context menu
│   ├── controls.css            # Compact buttons, inputs, selects, split-buttons, tables
│   └── views.css               # Capture, Analytics, Terminal, Interfaces, Rules, Bedpy views
└── src/
    ├── main.js                 # App bootstrap: store, drivers, commands, AppShell
    ├── core/                   # Uniform icons, DOM helpers, reactive store, commands, shortcuts
    ├── drivers/                # Backend communication layer (HTTP + SSE drivers)
    ├── config/                 # Menu Bar and contextual Ribbon definitions
    ├── shell/                  # AppShell, MenuBar, Ribbon, StatusBar, ContextMenu, AlertBar
    ├── terminal/               # Self-contained ANSI/VT100 terminal emulator widget
    └── views/                  # Functional workbench views (state preserved on switch)
```
