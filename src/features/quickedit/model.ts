/**
 * Pure helpers of the quick editor. They do not use the DOM or Solid.
 * They cover the line separator, the changed-on-disk message and the language label in the header.
 */
import { languageFor, type Lang } from "../diff/syntax";

/** The start of the message that the backend sends when a save finds the file changed on disk. */
export const CHANGED_ON_DISK = "The file changed on disk.";

/** Returns "\r\n" when the content has a CRLF line break. Otherwise it returns "\n". The editor keeps this separator on save. */
export function lineSeparatorOf(content: string): "\r\n" | "\n" {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

/** Returns true when a save failed because the file changed on disk. */
export function isStaleVersion(message: string): boolean {
  return message.startsWith(CHANGED_ON_DISK);
}

const LANGUAGE_NAMES: Record<Lang, string> = {
  rust: "Rust",
  ts: "TypeScript / JavaScript",
  json: "JSON",
  toml: "TOML",
  yaml: "YAML",
  md: "Markdown",
  css: "CSS",
  sql: "SQL",
  py: "Python",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  sh: "Shell",
  c: "C",
  cpp: "C++",
  cs: "C#",
  groovy: "Groovy / Gradle",
  ruby: "Ruby",
  php: "PHP",
  swift: "Swift",
  lua: "Lua",
  ps: "PowerShell",
  bat: "Batch",
  docker: "Dockerfile",
  make: "Makefile",
  hcl: "HCL / Terraform",
  scss: "SCSS / Less",
  properties: "Properties",
  ini: "INI / Config",
  env: "Environment file",
  xml: "XML",
  html: "HTML",
  text: "Plain text",
  dart: "Dart",
  scala: "Scala",
  r: "R",
  perl: "Perl",
  haskell: "Haskell / Elm / Dhall",
  elixir: "Elixir",
  erlang: "Erlang",
  ocaml: "OCaml",
  fsharp: "F#",
  julia: "Julia",
  zig: "Zig",
  nim: "Nim",
  crystal: "Crystal",
  vb: "Visual Basic",
  objc: "Objective-C",
  fortran: "Fortran",
  pascal: "Pascal / Delphi",
  verilog: "Verilog / SystemVerilog",
  vhdl: "VHDL",
  sol: "Solidity",
  proto: "Protocol Buffers / Thrift",
  graphql: "GraphQL",
  prisma: "Prisma",
  nix: "Nix",
  cmake: "CMake",
  vim: "Vim script",
  tcl: "Tcl",
  awk: "AWK",
  cabal: "Cabal",
  jsonnet: "Jsonnet",
  glsl: "GLSL / HLSL / WGSL",
  lisp: "Lisp / Scheme / Clojure",
  asm: "Assembly",
  tex: "LaTeX / BibTeX",
  rst: "reStructuredText",
  adoc: "AsciiDoc",
  org: "Org",
  diff: "Diff / Patch",
  csv: "CSV",
  tsv: "TSV",
  log: "Log",
  conf: "Server config",
  pip: "pip requirements",
  ignore: "Ignore / attributes",
};

/** Returns the name of the language that the syntax colours use for `path`, or "Plain text" when there is none. */
export function languageLabel(path: string): string {
  const lang = languageFor(path);
  return lang ? LANGUAGE_NAMES[lang] : "Plain text";
}

/** Returns the label of the line separator of `content`, as the footer shows it. */
export function lineEndLabel(content: string): "CRLF" | "LF" {
  return lineSeparatorOf(content) === "\r\n" ? "CRLF" : "LF";
}

/** What the commit bar of the quick editor needs to know to decide whether it can commit. */
export interface CommitState {
  message: string;
  /** A save or a commit is running. */
  busy: boolean;
  /** The text in the editor differs from the file on disk. */
  dirty: boolean;
  /** The file has changes in git (staged, unstaged or untracked) when the editor read it. */
  changedInGit: boolean;
  /** Conflict markers are left in the text. */
  conflicts: number;
  /** `RepoStateKind` of the repository ("clean", "merging", "rebasing"...). Undefined while unknown. */
  repoState?: string;
  /** Current branch, null on a detached HEAD, undefined while unknown. */
  branch?: string | null;
}

/** Why the bar cannot commit now (shown as the tooltip of the disabled buttons), or null when it can. */
export function commitBlocker(s: CommitState): string | null {
  if (s.busy) return "A save or a commit is running.";
  if (s.repoState && s.repoState !== "clean") return "A merge, rebase or similar operation is in progress. Finish it in Local changes first: one file cannot be committed during it.";
  if (s.conflicts > 0) return "Resolve the conflict markers in the text first.";
  if (s.message.trim().length === 0) return "Write a commit message first.";
  if (!s.dirty && !s.changedInGit) return "This file has no changes to commit.";
  return null;
}

/** Why "Commit & push" cannot push (a detached HEAD has no branch), or null. */
export function pushBlocker(s: Pick<CommitState, "branch">): string | null {
  return s.branch === null ? "HEAD is detached: there is no branch to push." : null;
}
