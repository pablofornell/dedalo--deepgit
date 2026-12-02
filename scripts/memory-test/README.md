# Memory test (TODO)

> **Status: TODO.** This folder is reserved for an automatic RAM test. Nothing runs yet.

## Goal

Measure the RAM of DeepGit on **Windows** (WebView2) and on Linux (WebKitGTK) with repos of different sizes,
and fail CI when a run goes above a limit. Version 1.1.6 fixed the Linux side (see below); Windows was not measured.

## Plan

1. **Test repos:** make synthetic repos with `git fast-import` (no network): about 50, 5 000, 50 000 and
   150 000 commits, with side branches, merges and tags. Optional: a `--filter=blob:none` clone of git/git
   (wide graph, ~86 000 commits).
2. **Run the real app:** release build with `--features tauri/custom-protocol`, a throw-away profile
   (Linux: **absolute** `XDG_CONFIG_HOME` / `XDG_DATA_HOME`; Windows: a temporary `APPDATA` / `LOCALAPPDATA`),
   and a prepared `workspace.json` with one project per repo.
3. **Measure the whole process tree:** the app process plus its web processes.
   - Linux: `Pss` and `Private_*` (USS) from `/proc/<pid>/smaps_rollup` for `deepgit` and `WebKit*`.
   - Windows: private working set of `deepgit.exe` and its `msedgewebview2.exe` children
     (`Get-CimInstance Win32_Process` for the tree, `Get-Process` / performance counters for memory).
4. **Scenarios:** idle after 25 s; after scrolling the log; after switching between the big projects
   (Ctrl+P); 30 s later. Repeat each run 3 times and use the median (one run varies by ±20–40 MB).
5. **CI:** a job on `windows-latest` and `ubuntu-24.04` that prints a table and fails above a limit set from
   the first runs. Start as a non-blocking (informational) job.

## Reference numbers (Linux, 1.1.6, total USS)

| Scenario | RAM |
|---|---|
| WebKit engine floor (empty MiniBrowser) | 76 MB |
| Small repos (≤ 215 commits) | 160–205 MB |
| 50 000 commits | 180–304 MB |
| git/git | 287–362 MB |
| Switch between 4 big repos | 340–357 MB (Rust process ~89 MB) |

## Gotchas

- A relative `XDG_CONFIG_HOME` is ignored (XDG spec): the app then opens the user's real profile.
- Linux: run under `dbus-run-session`, or the single-instance plugin hands off to an open DeepGit.
- The web process grows on the first scroll and then stays flat: lazy GC, not a leak. Compare medians.
- The Linux heap fix is in `src-tauri/src/memory.rs` (glibc only); it does nothing on Windows.
