# Changelog

One section per version, newest first. The section of a version becomes the change log of its GitHub Release
(`scripts/release-notes.sh`, called by `.github/workflows/release.yml`). Heading format: `## X.Y.Z - dd-mm-yyyy`.
Write short, user-facing lines.

## 1.4.0 - 14-12-2026

- **Start banner:** while DeepGit opens, a banner shows its name on a commit graph that grows. Each start draws a different history. The main window takes its place when your workspace is loaded.

## 1.3.1 - 11-12-2026

- **Open in file manager:** a folder button in the title bar (next to Push, Ctrl+Alt+O) opens the folder of the focused repository in Explorer, Finder or the file manager of your Linux desktop. Right-click a repository, a folder or the project card in the sidebar for the same item.

## 1.3.0 - 11-12-2026

- **Remote files:** the file tree is on the right by default (Settings → Remote files sets the side).
- **Remote files:** the code view has the VS Code find widget (Ctrl+F, Ctrl+H, match case, whole word, regex). Replace is read-only here: the files of a branch cannot be changed.
- **Remote files:** search the whole branch like the VS Code Search view (Ctrl+Shift+F): toggles, files to include and exclude, results by file, F4 to step through them.
- **Remote files:** Markdown files open as a rendered page by default, with a Preview / Code switch.
- **Syntax colours** for about 45 more languages and file types (Dart, Scala, Haskell, Elixir, Nix, Protobuf, GraphQL, LaTeX, logs, diffs, CSV, .gitignore and more).
- **Log filter bar:** in a narrow log column the filters become icons and then move into a "More filters" menu, instead of hiding behind the right column.
- **Diffs** are unified by default. Image diffs keep their own mode.
- **Copy path** gives a valid path for the system: backslashes on Windows.
- **Releases** now show this change log.

## 1.2.0 - 11-12-2026

- Spelling corrections at the top of the text menu (English and Spanish dictionaries, Settings → Appearance).
- Configurable keyboard shortcuts: Settings → Keymap (search, capture, conflicts, reset).
- Git identity in Settings → Git (`user.name` / `user.email`, global or per repository).
- The first click in the title bar is no longer lost. Pull and Push show a spinner while they run.
- About dialog with a new layout. Menus without an empty icon column.

## 1.1.7

- Remote files: browse a remote branch as a clean clone has it.

## 1.1.6

- Lower RAM use of the Rust process with large repositories.
