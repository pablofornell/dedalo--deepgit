# DeepGit: next iteration — tasks

## 1. Global
- [x] **Context menu (right-click):** Disable the default webview context menu in all of the application. Show only custom context menus.
- [x] **Date format:** All dates use `dd-mm-yyyy`. Remove the ISO format.
- [x] **Mouse side buttons:** Mouse back/forward buttons do back/forward navigation.
- [x] **Remove Git command hints:** Remove all "equivalent Git command" hints.
- [x] **App icon (tree):** Make the tree icon much denser as the distance from the trunk increases.

## 2. Projects
- [x] **Sort order:** Sort the project list alphabetically.
- [x] **Delete projects:** Delete a project without opening it first.
- [x] **Open a folder without a Git repo:** No error. Tell the user the folder is not a Git repository and offer to initialize one.

## 3. Repository tree (sidebar)
- [x] **Group by folder:** Repos in the same parent folder show as a nested tree, at all levels.
- [x] **Branch context menu:** Add "Copy branch name" to the branch right-click menu in the repository tree.
- [x] **Double-click on a branch of a different repo:** Switch to that repo and refresh the main commit list.
- [x] **Pull counters:** After a pull, refresh the per-repo counters in the repository tree.

## 4. Commit history
- [x] **Overlapping chips:** The count chip (`+3`) must not overlap the `HEAD` label.
- [x] **Selected commit highlight:** The border of the target commit node pulses slowly (soft glow).
- [x] **Branch dropdown:** After a checkout, the branch dropdown shows the new branch name.

## 5. Commit view (local changes)
- [x] **Commit fails with "Nothing to commit":** Find the root cause and fix it.
- [x] **External changes:** Commits made outside the app refresh the change counter and tab label (watch `.git` / index).

## 6. Status bar and notifications
- [x] **Global pull counter:** Refresh the counter of repos with available pulls after a pull.
- [x] **Alert icon:** Alerts are per project, the user can dismiss them, and they expire after a configurable time.

## 7. Branch matrix
- [x] **Bulk push with upstream:** For branches not tracked on the remote, "Push and set upstream" for all selected repos at the same time.

## 8. File view (mini editor)
- [x] **File tree position:** Move the file tree column to the right side of the editor.
- [x] **Git status colors:** Color file and folder names by Git status (modified, added, untracked, ignored, conflicted).
- [x] **Tab context menu:** Close, Close Others, Close All, Close Tabs to the Left/Right, Copy Path, Reveal in File Tree.
- [x] **Find / Find and Replace:** VS Code style floating widget (match case, whole word, regex, match count, replace / replace all).

## 9. Smart .gitignore
- [x] **Smart .gitignore:** Add ignore rules from the UI (right-click a file or folder → "Add to .gitignore", with pattern suggestions). Only edit `.gitignore`, no commit.

## 10. Iteration 4
- [x] **In-app icon:** Replace the out-of-date in-app icon with the current app icon everywhere (title bar, about dialog, splash, empty states).
- [x] **Image/GIF viewer for changes:** Visual preview (before/after, side by side, swipe/onion-skin, animated GIFs) instead of a text diff for image files.
- [x] **Create files in the Files view:** Right-click → "New File" / "New Folder" with an inline name field.
- [x] **About dialog:** "About" item in the options dropdown: name, icon, version, build date, links.
- [x] **Local changes: two fixed zones:** Unstaged and Staged are always visible (header, count, empty state, draggable remembered divider), so the layout never jumps.
- [x] **Local changes: rectangle selection:** Drag on rows or empty space to select several files (`Shift` adds, `Ctrl` toggles, auto-scroll at the edges).
- [x] **Local changes: stash selected files:** "Stash N files…" button and context menu item stash only the selected files (all changes when nothing is selected).
- [x] **Project filter:** Search field at the top of the Projects dropdown (case-insensitive, live, focused on open, Up/Down/Enter/Esc, empty state). The earlier repository filter in the sidebar was removed.

## 11. Memory
- [ ] **TODO — Automatic memory test (Windows and Linux):** Measure the RAM of the app and its web processes with repos of different sizes on `windows-latest` and `ubuntu-24.04` in CI, and fail above a limit. Plan and reference numbers: `scripts/memory-test/README.md`.

## 12. Iteration 5
- [x] **Context menu gap:** The tick and icon columns of a menu take space only when an item of that menu uses them (the text menu of a field has neither).
- [x] **Spelling corrections:** A right click on a misspelled word (commit message, quick-edit commit bar) shows corrections at the top of the text menu (bundled en_US and es_ES Hunspell dictionaries, Settings → Appearance → Spell check).
- [x] **Local changes: no empty "Changed files" tab:** The tab shows on Local changes only while a stash is open there.
- [x] **Lost first click in the title bar:** Root cause: the native window drag started on the mouse press and the window manager took the next click. The drag now starts after the pointer moves. A second click on a dropdown's own button closes it. Pull and Push show a spinner while they run.
- [x] **About dialog:** Same layout as Datum's About dialog.
- [x] **Configurable shortcuts:** Settings → Keymap (search, capture, alternatives, conflicts, reset).
- [x] **Git identity:** Settings → Git sets `user.name` / `user.email`, globally and per repository. A commit that fails for a missing identity offers "Set name and email".

## 13. Iteration 6
- [x] **Remote files: tree side:** The file tree is on the right of the content by default; Settings → Remote files sets the side.
- [x] **Remote files: find and replace:** Read-only CodeMirror view with the VS Code find widget (replace disabled, as VS Code does in read-only editors).
- [x] **Remote files: search the branch:** VS Code-style Search view (`rev_grep` = `git grep` over the commit), results by file, F4 / Shift+F4.
- [x] **Remote files: Markdown preview:** On by default for `.md` / `.markdown` / `.mdx`, Preview / Code switch.
- [x] **Syntax colours:** About 45 more languages and file types in `features/diff/syntax.ts`.
- [x] **Log filter bar in a narrow column:** The filters shrink to icons, then move into "More filters"; the normal look is unchanged.
- [x] **Unified diff by default:** All text diffs (one-time reset of the stored mode); image diffs unchanged.
- [x] **Copy path:** Every "Copy path" gives a path that is valid on the OS (`osPath`).
- [x] **Release notes:** The GitHub Release body starts with the section of `CHANGELOG.md` for the version (`scripts/release-notes.sh`).

## 14. Iteration 7
- [x] **Start banner:** A window with the name on a growing commit graph while the app opens; the main window is hidden until the workspace is loaded.
