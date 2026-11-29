/**
 * Lightweight, dependency-free syntax colouring for the diff viewer, the merge window and the quick editor.
 * A hand-written one-line scanner (keywords, strings, comments, numbers, a few heuristics for functions, types and
 * fields). It is stateless per line, so it can run on any visible line in any order; block comments are recognised
 * on the line that opens them and on following lines that start with `*`.
 *
 * Every language only produces the eight `TokenKind`s, which the views map to the `--dg-editor-*` colour tokens, so all
 * languages follow the dark and the light theme. Config formats (`.properties`, `.ini`, `.env`), markup (XML, HTML),
 * Markdown and the plain-text fallback have their own small scanners; the others share `scan` and a `Spec`.
 */

export type Lang =
  | "rust" | "ts" | "json" | "toml" | "yaml" | "md" | "css" | "scss" | "sql" | "py" | "go" | "java" | "kt" | "sh"
  | "c" | "cpp" | "cs" | "groovy" | "ruby" | "php" | "swift" | "lua" | "ps" | "bat" | "docker" | "make" | "hcl"
  | "properties" | "ini" | "env" | "xml" | "html" | "text";
export type TokenKind = "kw" | "str" | "num" | "com" | "fn" | "type" | "field" | "meta";

export interface Token {
  start: number;
  end: number;
  kind: TokenKind;
}

/** Lines longer than this are not tokenised (minified code). */
export const MAX_SYNTAX_LINE = 1500;

const EXT: Record<string, Lang> = {
  rs: "rust", ts: "ts", tsx: "ts", mts: "ts", cts: "ts", js: "ts", jsx: "ts", mjs: "ts", cjs: "ts",
  json: "json", jsonc: "json", json5: "json", geojson: "json", webmanifest: "json",
  toml: "toml", yaml: "yaml", yml: "yaml", md: "md", markdown: "md", mdx: "md",
  css: "css", scss: "scss", sass: "scss", less: "scss", sql: "sql", py: "py", pyi: "py", pyw: "py",
  go: "go", java: "java", kt: "kt", kts: "kt", sh: "sh", bash: "sh", zsh: "sh", ksh: "sh",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp", ino: "cpp", ipp: "cpp",
  cs: "cs", csx: "cs", groovy: "groovy", gradle: "groovy", gvy: "groovy", rb: "ruby", rake: "ruby", gemspec: "ruby",
  php: "php", phtml: "php", swift: "swift", lua: "lua", ps1: "ps", psm1: "ps", psd1: "ps", bat: "bat", cmd: "bat",
  dockerfile: "docker", mk: "make", make: "make", tf: "hcl", tfvars: "hcl", hcl: "hcl",
  properties: "properties", ini: "ini", cfg: "ini", conf: "ini", cnf: "ini", inf: "ini", desktop: "ini", service: "ini",
  socket: "ini", timer: "ini", repo: "ini", env: "env",
  xml: "xml", xsd: "xml", xsl: "xml", xslt: "xml", svg: "xml", plist: "xml", csproj: "xml", vbproj: "xml", fsproj: "xml",
  props: "xml", targets: "xml", config: "xml", wsdl: "xml", rss: "xml", atom: "xml", xaml: "xml", fxml: "xml", resx: "xml",
  nuspec: "xml", iml: "xml", kml: "xml", gpx: "xml",
  html: "html", htm: "html", xhtml: "html", vue: "html", svelte: "html", jsp: "html", ejs: "html", hbs: "html", astro: "html",
};

/** Files known by their whole name (lower case), mostly dot files and build files without a useful extension. */
const NAMES: Record<string, Lang> = {
  dockerfile: "docker", containerfile: "docker", makefile: "make", gnumakefile: "make", "cargo.lock": "toml", pipfile: "toml",
  gemfile: "ruby", rakefile: "ruby", vagrantfile: "ruby", podfile: "ruby", brewfile: "ruby", jenkinsfile: "groovy",
  ".bashrc": "sh", ".bash_profile": "sh", ".bash_aliases": "sh", ".zshrc": "sh", ".zprofile": "sh", ".profile": "sh", ".envrc": "sh",
  ".gitconfig": "ini", ".gitmodules": "ini", ".editorconfig": "ini", ".npmrc": "ini", ".hgrc": "ini", ".curlrc": "ini", ".flake8": "ini",
  ".pylintrc": "ini", ".babelrc": "json", ".eslintrc": "json", ".prettierrc": "json", ".env": "env",
};

/** Language of a path, or null when unknown. */
export function languageFor(path: string): Lang | null {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = NAMES[base];
  if (named) return named;
  if (base.startsWith("dockerfile.")) return "docker";
  if (base.startsWith(".env.")) return "env";
  const dot = base.lastIndexOf(".");
  return dot < 0 ? null : EXT[base.slice(dot + 1)] ?? null;
}

/** Language for the editor: the known one, or the generic scanner (strings, numbers, `#` `//` `;` comments) for any other text file. */
export function editorLanguageFor(path: string): Lang {
  return languageFor(path) ?? "text";
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

interface Spec {
  kw: Set<string>;
  /** Case-insensitive keywords (SQL, Dockerfile, PowerShell). */
  ci?: boolean;
  line: string[];
  block?: [string, string];
  quotes: string;
  /** Capitalised identifiers are types. */
  types?: boolean;
  /** `name(` is a function, `name!` too (Rust macros). */
  calls?: boolean;
  /** `.name` is a field. */
  fields?: boolean;
  /** `->name` is a field too (C, C++, PHP). */
  arrow?: boolean;
  /** `$VAR` / `${VAR}` / `$(VAR)` are fields. */
  dollar?: boolean;
  /** `%VAR%` and `%1` are fields (batch files). */
  percent?: boolean;
  /** `@name` is a keyword (CSS at-rules). */
  atrule?: boolean;
  /** Matches at the start of the trimmed line (attributes, decorators, preprocessor lines). */
  meta?: RegExp;
}

const C_KW = "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while NULL true false bool";
const CPP_KW = `${C_KW} alignas alignof and asm catch class constexpr const_cast decltype delete dynamic_cast explicit export final friend mutable namespace new noexcept nullptr operator or override private protected public reinterpret_cast static_assert static_cast template this throw try typeid typename using virtual`;
const CS_KW = "abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in init int interface internal is lock long namespace new null object operator out override params partial private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile where while yield";
const GROOVY_KW = "as assert break case catch class continue def default do else enum extends false finally for if implements import in instanceof interface new null package return super switch this throw throws trait true try var while plugins repositories dependencies implementation api compileOnly runtimeOnly testImplementation testRuntimeOnly annotationProcessor classpath apply plugin task buildscript allprojects subprojects pluginManagement";

const SPECS: Partial<Record<Lang, Spec>> = {
  rust: {
    kw: words("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"),
    line: ["//"], block: ["/*", "*/"], quotes: '"', types: true, calls: true, fields: true, meta: /^#!?\[/,
  },
  ts: {
    kw: words("abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while yield declare namespace keyof satisfies"),
    line: ["//"], block: ["/*", "*/"], quotes: "\"'`", types: true, calls: true, fields: true,
  },
  json: { kw: words("true false null"), line: ["//"], block: ["/*", "*/"], quotes: '"' },
  toml: { kw: words("true false"), line: ["#"], quotes: "\"'" },
  yaml: { kw: words("true false null yes no on off"), line: ["#"], quotes: "\"'" },
  md: { kw: new Set(), line: [], quotes: "" },
  css: { kw: words("important inherit initial none auto"), line: [], block: ["/*", "*/"], quotes: "\"'", calls: true, atrule: true },
  scss: { kw: words("important inherit initial none auto"), line: ["//"], block: ["/*", "*/"], quotes: "\"'", calls: true, atrule: true, dollar: true },
  sql: {
    kw: words("select from where and or not null insert into values update set delete create table alter drop index unique primary key foreign references default check constraint join left right inner outer on group by order having limit offset as distinct union all case when then else end begin commit rollback true false if exists add column cascade desc asc with returning using over partition"),
    ci: true, line: ["--"], block: ["/*", "*/"], quotes: "\"'", calls: true,
  },
  py: {
    kw: words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self"),
    line: ["#"], quotes: "\"'", types: true, calls: true, fields: true, meta: /^@/,
  },
  go: {
    kw: words("break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var"),
    line: ["//"], block: ["/*", "*/"], quotes: "\"'`", types: true, calls: true, fields: true,
  },
  java: {
    kw: words("abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for if implements import instanceof int interface long native new null package private protected public return short static super switch synchronized this throw throws transient true try void volatile while var record"),
    line: ["//"], block: ["/*", "*/"], quotes: '"\'', types: true, calls: true, fields: true, meta: /^@/,
  },
  kt: {
    kw: words("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where abstract actual annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg"),
    line: ["//"], block: ["/*", "*/"], quotes: '"\'', types: true, calls: true, fields: true, meta: /^@/,
  },
  sh: {
    kw: words("if then else elif fi for while until do done case esac function in select return exit export local readonly set unset source alias true false"),
    line: ["#"], quotes: "\"'", calls: false, dollar: true,
  },
  c: { kw: words(C_KW), line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, arrow: true, meta: /^#\s*\w+/ },
  cpp: { kw: words(CPP_KW), line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, arrow: true, meta: /^#\s*\w+/ },
  cs: { kw: words(CS_KW), line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, meta: /^(#\s*\w+|\[[A-Z]\w*(\(.*\))?\]\s*$)/ },
  groovy: { kw: words(GROOVY_KW), line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, meta: /^@/ },
  ruby: {
    kw: words("alias and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative include extend attr_accessor attr_reader attr_writer puts"),
    line: ["#"], quotes: "\"'", types: true, calls: true, fields: true,
  },
  php: {
    kw: words("abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true false try unset use var while yield self parent"),
    line: ["//", "#"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, arrow: true, dollar: true, meta: /^\s*(<\?php|\?>)\s*$/,
  },
  swift: {
    kw: words("actor as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in indirect init inout internal is let nil nonisolated open operator override private protocol public repeat rethrows return self Self static struct subscript super switch throw throws true try typealias var weak where while"),
    line: ["//"], block: ["/*", "*/"], quotes: '"', types: true, calls: true, fields: true, meta: /^@/,
  },
  lua: {
    kw: words("and break do else elseif end false for function goto if in local nil not or repeat return then true until while"),
    line: ["--"], block: ["--[[", "]]"], quotes: "\"'", calls: true, fields: true,
  },
  ps: {
    kw: words("begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from function if in param process return switch throw trap try until using while workflow"),
    ci: true, line: ["#"], block: ["<#", "#>"], quotes: "\"'", dollar: true,
  },
  bat: {
    kw: words("if else for in do goto call echo set setlocal endlocal exit not exist defined errorlevel pause start cd copy del move mkdir rmdir type"),
    ci: true, line: [], quotes: '"', percent: true,
  },
  docker: { kw: words("as"), ci: true, line: ["#"], quotes: "\"'", dollar: true },
  make: {
    kw: words("ifeq ifneq ifdef ifndef else endif include sinclude define endef export unexport override vpath"),
    line: ["#"], quotes: "\"'", dollar: true,
  },
  hcl: {
    kw: words("resource variable output module provider data locals terraform for in if true false null"),
    line: ["#", "//"], block: ["/*", "*/"], quotes: '"', calls: true,
  },
};

const isIdStart = (c: string) => /[A-Za-z_$]/.test(c);
const isIdChar = (c: string) => /[\w$]/.test(c);
const isDigit = (c: string) => c >= "0" && c <= "9";
const NUMBER = /^(0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(\.\d+)?([eE][+-]?\d+)?)[A-Za-z]*%?/;

/** Tokens of one line (only coloured ones; gaps are plain text). Sorted and non-overlapping. */
export function tokenize(lang: Lang, text: string): Token[] {
  if (text.length > MAX_SYNTAX_LINE || text.length === 0) return [];
  switch (lang) {
    case "md":
      return tokenizeMarkdown(text);
    case "properties":
    case "ini":
    case "env":
      return tokenizeConfig(lang, text);
    case "xml":
    case "html":
      return tokenizeMarkup(text);
    case "text":
      return tokenizeText(text);
  }
  const spec = SPECS[lang];
  if (!spec) return [];
  const out: Token[] = [];
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;

  if (spec.meta && spec.meta.test(trimmed)) return [{ start: lead, end: text.length, kind: "meta" }];
  if (lang === "toml") {
    const sec = /^\s*(\[\[?[^\]]+\]\]?)/.exec(text);
    if (sec) {
      out.push({ start: sec.index + sec[0].length - sec[1].length, end: sec.index + sec[0].length, kind: "type" });
      return out.concat(scan(spec, text, sec[0].length, "toml"));
    }
  }
  if (lang === "docker") {
    const ins = DOCKER_INSTRUCTION.exec(text);
    if (ins) {
      out.push({ start: ins[1].length, end: ins[0].length, kind: "kw" });
      return out.concat(scan(spec, text, ins[0].length, lang));
    }
  }
  if (lang === "make") return tokenizeMake(spec, text);
  if (lang === "bat") {
    if (/^\s*(rem(\s|$)|::)/i.test(text)) return [{ start: lead, end: text.length, kind: "com" }];
    const label = /^\s*(:[^\s:][^\s]*)/.exec(text);
    if (label) return [{ start: label.index + label[0].length - label[1].length, end: label[0].length, kind: "type" }];
  }
  // JSDoc-like continuation lines
  if (spec.block && /^\*(\s|\/|$)/.test(trimmed)) {
    return [{ start: lead, end: text.length, kind: "com" }];
  }
  return scan(spec, text, 0, lang);
}

const DOCKER_INSTRUCTION = /^(\s*)(?:onbuild\s+)?(?:from|run|cmd|label|maintainer|expose|env|add|copy|entrypoint|volume|user|workdir|arg|stopsignal|healthcheck|shell)\b/i;

/** Makefile: `target:` lines are types, `NAME =` assignments are fields, `$(VAR)` references are fields (see `scan`). */
function tokenizeMake(spec: Spec, text: string): Token[] {
  if (text[0] !== "\t") {
    const assign = /^\s*([A-Za-z_][\w.]*)\s*(?:[:?+!]|::)?=/.exec(text);
    if (assign) {
      const start = text.indexOf(assign[1]);
      const head: Token[] = [{ start, end: start + assign[1].length, kind: "field" }];
      return head.concat(scan(spec, text, assign[0].length, "make"));
    }
    const target = /^([^\s#=:\t][^#=:]*?)\s*::?(?!=)/.exec(text);
    if (target && !/^\s*(if|else|endif|include|define|endef|export)/.test(text)) {
      const head: Token[] = [{ start: 0, end: target[1].length, kind: "type" }];
      return head.concat(scan(spec, text, target[0].length, "make"));
    }
  }
  return scan(spec, text, 0, "make");
}

/** Languages where `#` is a comment only after whitespace. */
const WORD_START_HASH = new Set<Lang>(["sh", "yaml", "make", "docker"]);

function scan(spec: Spec, text: string, from: number, lang: Lang): Token[] {
  const out: Token[] = [];
  const n = text.length;
  let i = from;
  // YAML / TOML keys and JSON keys are fields
  let keyEnd = -1;
  if (lang === "yaml") {
    const m = /^(\s*(?:-\s+)?)([A-Za-z0-9_.\-/"']+)\s*:(\s|$)/.exec(text.slice(i));
    if (m) {
      const s = i + m[1].length;
      keyEnd = s + m[2].length;
      out.push({ start: s, end: keyEnd, kind: "field" });
      i = keyEnd;
    }
  } else if (lang === "toml" || lang === "hcl") {
    const m = /^\s*([A-Za-z0-9_.\-"']+)\s*=(?!=)/.exec(text.slice(i));
    if (m && i === 0) {
      const s = text.indexOf(m[1]);
      keyEnd = s + m[1].length;
      out.push({ start: s, end: keyEnd, kind: "field" });
      i = keyEnd;
    }
  }
  while (i < n) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    // comments (block first: Lua's `--[[` starts like its line comment)
    if (spec.block && text.startsWith(spec.block[0], i)) {
      const close = text.indexOf(spec.block[1], i + spec.block[0].length);
      const end = close < 0 ? n : close + spec.block[1].length;
      out.push({ start: i, end, kind: "com" });
      i = end;
      continue;
    }
    // In shell, YAML, Makefile and Dockerfile `#` starts a comment only at the start of a word (`a#b` in a URL or a value is text).
    // In the other languages (TOML, Python, Ruby...) it is a comment wherever it appears outside a string.
    const lc = spec.line.find((m) => text.startsWith(m, i));
    if (lc && !(lc === "#" && i > 0 && WORD_START_HASH.has(lang) && !/\s/.test(text[i - 1]))) {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    // strings
    if (spec.quotes.includes(c)) {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      const end = Math.min(n, j + 1);
      let kind: TokenKind = "str";
      if (lang === "json") {
        const after = text.slice(end).trimStart();
        if (after.startsWith(":")) kind = "field";
      }
      out.push({ start: i, end, kind });
      i = end;
      continue;
    }
    if (spec.dollar && c === "$") {
      const m = /^\$(\{[^}]*\}|\([^)]*\)|[A-Za-z_]\w*|[0-9@#?*$!<^-])/.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "field" });
        i += m[0].length;
        continue;
      }
    }
    if (spec.percent && c === "%") {
      const m = /^%(~?[\w:.~,=*-]+%|~?[0-9*])/.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "field" });
        i += m[0].length;
        continue;
      }
    }
    if (spec.atrule && c === "@") {
      const m = /^@[\w-]+/.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "kw" });
        i += m[0].length;
        continue;
      }
    }
    // numbers
    const prev = i > 0 ? text[i - 1] : " ";
    if (isDigit(c) && !isIdChar(prev)) {
      const m = NUMBER.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "num" });
        i += m[0].length;
        continue;
      }
    }
    if ((lang === "css" || lang === "scss") && c === "#" && /^#[0-9a-fA-F]{3,8}\b/.test(text.slice(i))) {
      const m = /^#[0-9a-fA-F]{3,8}/.exec(text.slice(i)) as RegExpExecArray;
      out.push({ start: i, end: i + m[0].length, kind: "num" });
      i += m[0].length;
      continue;
    }
    // identifiers
    if (isIdStart(c)) {
      const css = lang === "css" || lang === "scss";
      let j = i + 1;
      while (j < n && (isIdChar(text[j]) || (css && text[j] === "-"))) j++;
      const word = text.slice(i, j);
      const key = spec.ci ? word.toLowerCase() : word;
      if (spec.kw.has(key) && !(css && text[i - 1] === "-")) {
        out.push({ start: i, end: j, kind: "kw" });
      } else if (css && /^\s*:/.test(text.slice(j)) && !/^\s*:\s*[a-z-]*\s*[{,]/.test(text.slice(j))) {
        out.push({ start: i, end: j, kind: "field" });
      } else if (spec.calls && (text[j] === "(" || (lang === "rust" && text[j] === "!" && text[j + 1] !== "="))) {
        out.push({ start: i, end: j, kind: "fn" });
      } else if (spec.fields && lang !== "sql" && (prev === "." || (spec.arrow && prev === ">" && text[i - 2] === "-"))) {
        out.push({ start: i, end: j, kind: "field" });
      } else if (spec.types && /^[A-Z]/.test(word) && /[a-z]/.test(word)) {
        out.push({ start: i, end: j, kind: "type" });
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ config files

const TRUE_FALSE = /^(true|false|yes|no|on|off|null|none)$/i;
const PLAIN_NUMBER = /^[-+]?(0[xX][0-9a-fA-F]+|\d[\d_]*(\.\d+)?([eE][+-]?\d+)?)[A-Za-z%]{0,3}$/;
/** `${name:default}`, `$NAME`, `%{name}`, `@name@`: placeholders inside a value. */
const PLACEHOLDER = /\$\{[^}]*\}|\$[A-Za-z_]\w*|%\{[^}]*\}|@[A-Za-z_][\w.]*@/g;

/** Tokens of the value of a config line from `from` on: a keyword, a number or a string with its placeholders. */
function configValue(text: string, from: number, inlineComment: boolean): Token[] {
  const tail: Token[] = [];
  let end = text.length;
  if (inlineComment) {
    // ` #` or ` ;` outside quotes starts a comment
    let quote = "";
    for (let i = from; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if ((c === '"' || c === "'") && (i === from || /[\s=]/.test(text[i - 1]))) quote = c;
      else if ((c === "#" || c === ";") && i > from && /\s/.test(text[i - 1])) {
        tail.push({ start: i, end: text.length, kind: "com" });
        end = i;
        break;
      }
    }
  }
  let start = from;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (start >= end) return tail;
  const value = text.slice(start, end);
  if (TRUE_FALSE.test(value)) return ([{ start, end, kind: "kw" }] as Token[]).concat(tail);
  if (PLAIN_NUMBER.test(value)) return ([{ start, end, kind: "num" }] as Token[]).concat(tail);
  const parts: Token[] = [];
  let at = start;
  PLACEHOLDER.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PLACEHOLDER.exec(value))) {
    const s = start + m.index;
    if (s > at) parts.push({ start: at, end: s, kind: "str" });
    parts.push({ start: s, end: s + m[0].length, kind: "meta" });
    at = s + m[0].length;
  }
  if (at < end) parts.push({ start: at, end, kind: "str" });
  return parts.concat(tail);
}

/** `.properties`, `.ini`, `.env` and similar: comments, `[sections]`, `key = value` (key is a field, value a string, number or keyword). */
function tokenizeConfig(lang: "properties" | "ini" | "env", text: string): Token[] {
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;
  if (trimmed.length === 0) return [];
  const first = trimmed[0];
  if (first === "#" || (lang === "properties" ? first === "!" : first === ";")) return [{ start: lead, end: text.length, kind: "com" }];
  if (lang !== "properties") {
    const sec = /^\[[^\]]*\]/.exec(trimmed);
    if (sec) {
      const after = lead + sec[0].length;
      const out: Token[] = [{ start: lead, end: after, kind: "type" }];
      const com = /[#;]/.exec(text.slice(after));
      if (com && /^\s*$/.test(text.slice(after, after + com.index))) out.push({ start: after + com.index, end: text.length, kind: "com" });
      return out;
    }
  }
  const out: Token[] = [];
  let at = lead;
  if (lang !== "properties") {
    const ex = /^export\s+(?=\S)/.exec(trimmed);
    if (ex) {
      out.push({ start: lead, end: lead + 6, kind: "kw" });
      at = lead + ex[0].length;
    }
  }
  const rest = text.slice(at);
  // properties: the key ends at the first unescaped `=`, `:` or space; the others: at the first `=` or `:`
  const key = lang === "properties" ? /^((?:[^\s=:\\]|\\.)+)(\s*[=:]\s*|\s+)/.exec(rest) : /^([^\s=:#;][^=:#;]*?)\s*[=:]\s*/.exec(rest);
  if (!key) {
    if (lang === "properties") return out.concat([{ start: at, end: text.length, kind: "field" }]);
    return out.concat(tokenizeText(rest).map((t) => ({ ...t, start: t.start + at, end: t.end + at })));
  }
  out.push({ start: at, end: at + key[1].length, kind: "field" });
  return out.concat(configValue(text, at + key[0].length, lang !== "properties"));
}

// ------------------------------------------------------------------------------------------ XML / HTML

/** One line of XML or HTML: tags (`<name`, `>`) are keywords, attribute names fields, attribute values strings. A line that continues a tag is detected from its first characters. */
function tokenizeMarkup(text: string): Token[] {
  const out: Token[] = [];
  const n = text.length;
  let i = 0;
  let inTag = /^\s*(?:[A-Za-z_:@][\w:.@-]*\s*=\s*["']|\/?>)/.test(text);
  while (i < n) {
    const c = text[i];
    if (!inTag) {
      if (text.startsWith("<!--", i)) {
        const close = text.indexOf("-->", i + 4);
        const end = close < 0 ? n : close + 3;
        out.push({ start: i, end, kind: "com" });
        i = end;
      } else if (text.startsWith("<![CDATA[", i)) {
        const close = text.indexOf("]]>", i + 9);
        const end = close < 0 ? n : close + 3;
        out.push({ start: i, end, kind: "str" });
        i = end;
      } else if (c === "<" && (text[i + 1] === "?" || text[i + 1] === "!")) {
        const close = text.indexOf(">", i + 2);
        const end = close < 0 ? n : close + 1;
        out.push({ start: i, end, kind: "meta" });
        i = end;
      } else if (c === "<") {
        const m = /^<\/?[A-Za-z_][\w:.-]*/.exec(text.slice(i, i + 200));
        if (m) {
          out.push({ start: i, end: i + m[0].length, kind: "kw" });
          i += m[0].length;
          inTag = true;
        } else i++;
      } else if (c === "&") {
        const m = /^&(#\d+|#x[0-9a-fA-F]+|[A-Za-z]\w*);/.exec(text.slice(i, i + 12));
        if (m) {
          out.push({ start: i, end: i + m[0].length, kind: "num" });
          i += m[0].length;
        } else i++;
      } else i++;
      continue;
    }
    if (c === ">" || text.startsWith("/>", i)) {
      const len = c === ">" ? 1 : 2;
      out.push({ start: i, end: i + len, kind: "kw" });
      i += len;
      inTag = false;
    } else if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      const end = close < 0 ? n : close + 1;
      out.push({ start: i, end, kind: "str" });
      i = end;
    } else if (c === "=") {
      i++;
      while (i < n && text[i] === " ") i++;
      if (i < n && text[i] !== '"' && text[i] !== "'" && text[i] !== ">") {
        const m = /^[^\s>"'/]+/.exec(text.slice(i));
        if (m) {
          out.push({ start: i, end: i + m[0].length, kind: "str" });
          i += m[0].length;
        }
      }
    } else {
      const m = /^[A-Za-z_:@][\w:.@-]*/.exec(text.slice(i, i + 200));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "field" });
        i += m[0].length;
      } else i++;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------ plain text

/**
 * The fallback for a file of unknown type: comment lines (`#`, `//`, `;`), a trailing ` #` or ` //` comment, quoted strings that close on
 * the same line (an apostrophe in a word is no quote), numbers, `true` / `false` / `null`, `[sections]` and the key of `key = value`.
 */
function tokenizeText(text: string): Token[] {
  const n = text.length;
  const trimmed = text.trimStart();
  const lead = n - trimmed.length;
  if (trimmed.length === 0) return [];
  if (trimmed[0] === "#" || trimmed[0] === ";" || trimmed.startsWith("//")) return [{ start: lead, end: n, kind: "com" }];
  const out: Token[] = [];
  const sec = /^\s*(\[[^\]]+\])\s*$/.exec(text);
  if (sec) return [{ start: lead, end: lead + sec[1].length, kind: "type" }];
  let i = 0;
  const key = /^\s*([\w.@/-]+)\s*=(?!=)/.exec(text);
  if (key) {
    out.push({ start: lead, end: lead + key[1].length, kind: "field" });
    i = key[0].length;
  }
  while (i < n) {
    const c = text[i];
    const prev = i > 0 ? text[i - 1] : " ";
    if ((c === "#" || (c === "/" && text[i + 1] === "/")) && /\s/.test(prev)) {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    if (c === '"' || c === "`" || (c === "'" && !isIdChar(prev))) {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      if (j < n && !(c === "'" && isIdChar(text[j + 1] ?? " "))) {
        out.push({ start: i, end: j + 1, kind: "str" });
        i = j + 1;
        continue;
      }
    }
    if (isDigit(c) && !isIdChar(prev)) {
      const m = NUMBER.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "num" });
        i += m[0].length;
        continue;
      }
    }
    if (isIdStart(c) && !isIdChar(prev)) {
      let j = i + 1;
      while (j < n && isIdChar(text[j])) j++;
      if (/^(true|false|null)$/.test(text.slice(i, j))) out.push({ start: i, end: j, kind: "kw" });
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ Markdown

function tokenizeMarkdown(text: string): Token[] {
  const head = /^\s{0,3}(#{1,6})\s/.exec(text);
  if (head) return [{ start: 0, end: text.length, kind: "kw" }];
  if (/^\s*(```|~~~)/.test(text)) return [{ start: 0, end: text.length, kind: "meta" }];
  if (/^\s{0,3}>/.test(text)) return [{ start: 0, end: text.length, kind: "com" }];
  const out: Token[] = [];
  const bullet = /^\s*([-*+]|\d+\.)\s/.exec(text);
  if (bullet) out.push({ start: bullet[0].length - bullet[1].length - 1, end: bullet[0].length - 1, kind: "kw" });
  // later patterns only fill the gaps that the earlier ones left
  const add = (t: Token): void => {
    if (!out.some((o) => t.start < o.end && o.start < t.end)) out.push(t);
  };
  let m: RegExpExecArray | null;
  const code = /`[^`]*`/g;
  while ((m = code.exec(text))) add({ start: m.index, end: m.index + m[0].length, kind: "str" });
  const link = /!?\[([^\]]*)\]\(([^)]*)\)/g;
  while ((m = link.exec(text))) {
    const textEnd = m.index + m[0].indexOf("](");
    add({ start: m.index, end: textEnd + 1, kind: "fn" });
    add({ start: textEnd + 1, end: m.index + m[0].length, kind: "str" });
  }
  const bold = /(\*\*|__)(?=\S)[^*_]+?\1/g;
  while ((m = bold.exec(text))) add({ start: m.index, end: m.index + m[0].length, kind: "kw" });
  if (/^\s*\|/.test(text)) {
    const bar = /\|/g;
    while ((m = bar.exec(text))) add({ start: m.index, end: m.index + 1, kind: "meta" });
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface Segment {
  text: string;
  kind?: TokenKind;
  /** Part of a word-level change. */
  word?: boolean;
}

/** Cuts a line at every token and word-span boundary so the view can render one element per segment. */
export function segmentsOf(text: string, tokens: readonly Token[], spans: readonly { start: number; end: number }[]): Segment[] {
  if (text.length === 0) return [];
  if (tokens.length === 0 && spans.length === 0) return [{ text }];
  const cuts = new Set<number>([0, text.length]);
  for (const t of tokens) {
    cuts.add(t.start);
    cuts.add(t.end);
  }
  for (const s of spans) {
    cuts.add(Math.max(0, s.start));
    cuts.add(Math.min(text.length, s.end));
  }
  const points = [...cuts].filter((p) => p >= 0 && p <= text.length).sort((a, b) => a - b);
  const out: Segment[] = [];
  let ti = 0;
  let si = 0;
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k];
    const b = points[k + 1];
    while (ti < tokens.length && tokens[ti].end <= a) ti++;
    while (si < spans.length && spans[si].end <= a) si++;
    const tok = ti < tokens.length && tokens[ti].start <= a ? tokens[ti] : undefined;
    const word = si < spans.length && spans[si].start <= a;
    out.push({ text: text.slice(a, b), kind: tok?.kind, word: word || undefined });
  }
  return out;
}
