/**
 * Lightweight, dependency-free syntax colouring for the diff viewer, the merge window and the quick editor.
 * A hand-written one-line scanner (keywords, strings, comments, numbers, a few heuristics for functions, types and
 * fields). It is stateless per line, so it can run on any visible line in any order; block comments are recognised
 * on the line that opens them and on following lines that start with `*`.
 *
 * Every language only produces the eight `TokenKind`s, which the views map to the `--dg-editor-*` colour tokens, so all
 * languages follow the dark and the light theme. Config formats (`.properties`, `.ini`, `.env`), markup (XML, HTML),
 * Markdown and the plain-text fallback have their own small scanners; the others share `scan` and a `Spec`. The Lisp family,
 * assembly, TeX, reStructuredText, AsciiDoc, Org, patches, CSV / TSV, log files, server configs (nginx, Apache, Caddy), pip
 * requirement files and ignore files do not fit a `Spec` and have a small scanner each (see the sections below).
 */

export type Lang =
  | "rust" | "ts" | "json" | "toml" | "yaml" | "md" | "css" | "scss" | "sql" | "py" | "go" | "java" | "kt" | "sh"
  | "c" | "cpp" | "cs" | "groovy" | "ruby" | "php" | "swift" | "lua" | "ps" | "bat" | "docker" | "make" | "hcl"
  | "properties" | "ini" | "env" | "xml" | "html" | "text"
  | "dart" | "scala" | "r" | "perl" | "haskell" | "elixir" | "erlang" | "ocaml" | "fsharp" | "julia" | "zig" | "nim" | "crystal"
  | "vb" | "objc" | "fortran" | "pascal" | "verilog" | "vhdl" | "sol" | "proto" | "graphql" | "prisma" | "nix" | "cmake" | "vim"
  | "tcl" | "awk" | "cabal" | "jsonnet" | "glsl"
  | "lisp" | "asm" | "tex" | "rst" | "adoc" | "org" | "diff" | "csv" | "tsv" | "log" | "conf" | "pip" | "ignore";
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
  // templates that are HTML with placeholders
  j2: "html", jinja: "html", jinja2: "html", twig: "html", liquid: "html", njk: "html", mustache: "html", erb: "html", eex: "html",
  heex: "html", leex: "html", gohtml: "html", cshtml: "html", razor: "html",
  // JSON-likes, SQL dialects, shaders and the other dialects of a language that is already known
  jsonl: "json", ndjson: "json", ipynb: "json", har: "json", "code-workspace": "json", jsonld: "json", avsc: "json", tfstate: "json",
  jshintrc: "json", swcrc: "json", stylelintrc: "json", lintstagedrc: "json", huskyrc: "json", nycrc: "json", releaserc: "json",
  psql: "sql", pgsql: "sql", mysql: "sql", plsql: "sql", tsql: "sql", ddl: "sql", dml: "sql", hql: "sql", cql: "sql", sqlite: "sql",
  cu: "cpp", cuh: "cpp", metal: "cpp", styl: "scss", stylus: "scss", pcss: "css", postcss: "css", rmd: "md", qmd: "md",
  fish: "sh", csh: "sh", tcsh: "sh", ebuild: "sh", bats: "sh", pyx: "py", pxd: "py", pxi: "py", bzl: "py", bazel: "py", star: "py", sky: "py",
  ru: "ruby", rbi: "ruby", rbs: "ruby", jbuilder: "ruby", thor: "ruby", podspec: "ruby", mak: "make", yamllint: "yaml",
  vcxproj: "xml", storyboard: "xml", xib: "xml", ui: "xml", qrc: "xml", wxs: "xml", dtd: "xml", opml: "xml", xliff: "xml",
  coveragerc: "ini", pypirc: "ini", wgetrc: "ini", yarnrc: "ini", xcconfig: "ini",
  // other languages
  dart: "dart", scala: "scala", sc: "scala", sbt: "scala", r: "r", rprofile: "r", pl: "perl", pm: "perl", t: "perl", pod: "perl",
  hs: "haskell", lhs: "haskell", hsc: "haskell", elm: "haskell", purs: "haskell", dhall: "haskell", ex: "elixir", exs: "elixir",
  erl: "erlang", hrl: "erlang", escript: "erlang", clj: "lisp", cljs: "lisp", cljc: "lisp", edn: "lisp", bb: "lisp", lisp: "lisp",
  lsp: "lisp", cl: "lisp", el: "lisp", scm: "lisp", ss: "lisp", sld: "lisp", rkt: "lisp", rktl: "lisp", scrbl: "lisp", fnl: "lisp",
  asd: "lisp", ml: "ocaml", mli: "ocaml", mll: "ocaml", mly: "ocaml", fs: "fsharp", fsi: "fsharp", fsx: "fsharp", fsscript: "fsharp",
  jl: "julia", zig: "zig", zon: "zig", nim: "nim", nims: "nim", nimble: "nim", cr: "crystal", vb: "vb", vbs: "vb", bas: "vb", vba: "vb",
  m: "objc", mm: "objc", f: "fortran", for: "fortran", f90: "fortran", f95: "fortran", f03: "fortran", f08: "fortran", fpp: "fortran",
  pas: "pascal", pp: "pascal", dpr: "pascal", dpk: "pascal", lpr: "pascal", asm: "asm", s: "asm", nasm: "asm", masm: "asm",
  v: "verilog", sv: "verilog", svh: "verilog", vh: "verilog", vhd: "vhdl", vhdl: "vhdl", vho: "vhdl", sol: "sol", proto: "proto",
  thrift: "proto", graphql: "graphql", gql: "graphql", graphqls: "graphql", prisma: "prisma", nix: "nix", cmake: "cmake", vim: "vim",
  vimrc: "vim", tcl: "tcl", tk: "tcl", awk: "awk", cabal: "cabal", jsonnet: "jsonnet", libsonnet: "jsonnet",
  glsl: "glsl", vert: "glsl", frag: "glsl", geom: "glsl", comp: "glsl", tesc: "glsl", tese: "glsl", hlsl: "glsl", fx: "glsl", wgsl: "glsl",
  cginc: "glsl", tex: "tex", sty: "tex", cls: "tex", ltx: "tex", bib: "tex", dtx: "tex", rst: "rst", rest: "rst", adoc: "adoc",
  asciidoc: "adoc", org: "org", diff: "diff", patch: "diff", rej: "diff", csv: "csv", tsv: "tsv", log: "log",
};

/** Files known by their whole name (lower case), mostly dot files and build files without a useful extension. */
const NAMES: Record<string, Lang> = {
  dockerfile: "docker", containerfile: "docker", makefile: "make", gnumakefile: "make", "cargo.lock": "toml", pipfile: "toml",
  gemfile: "ruby", rakefile: "ruby", vagrantfile: "ruby", podfile: "ruby", brewfile: "ruby", jenkinsfile: "groovy",
  ".bashrc": "sh", ".bash_profile": "sh", ".bash_aliases": "sh", ".zshrc": "sh", ".zprofile": "sh", ".profile": "sh", ".envrc": "sh",
  ".gitconfig": "ini", ".gitmodules": "ini", ".editorconfig": "ini", ".npmrc": "ini", ".hgrc": "ini", ".curlrc": "ini", ".flake8": "ini",
  ".pylintrc": "ini", ".babelrc": "json", ".eslintrc": "json", ".prettierrc": "json", ".env": "env",
  "cmakelists.txt": "cmake", "meson.build": "py", "meson_options.txt": "py", build: "py", "build.bazel": "py", workspace: "py",
  "workspace.bazel": "py", "module.bazel": "py", justfile: "make", ".justfile": "make", earthfile: "docker", procfile: "ini",
  ".vimrc": "vim", _vimrc: "vim", ".gvimrc": "vim", _gvimrc: "vim", vimrc: "vim", ".emacs": "lisp", ".spacemacs": "lisp",
  "nginx.conf": "conf", "httpd.conf": "conf", "apache2.conf": "conf", "apache.conf": "conf", "httpd-vhosts.conf": "conf",
  ".htaccess": "conf", "haproxy.cfg": "conf", "mime.types": "conf", ".gitattributes": "ignore", codeowners: "ignore",
  "cabal.project": "cabal", ".rprofile": "r", ".renviron": "env",
  ".jshintrc": "json", ".swcrc": "json", ".stylelintrc": "json", ".lintstagedrc": "json", ".huskyrc": "json", ".jscsrc": "json",
  ".bowerrc": "json", ".nycrc": "json", ".releaserc": "json", ".mocharc": "json", ".watchmanconfig": "json", ".luarc.json": "json",
  ".clang-format": "yaml", ".clang-tidy": "yaml", ".clangd": "yaml", ".yamllint": "yaml", ".gemrc": "yaml", ".condarc": "yaml",
  ".ansible-lint": "yaml", "pubspec.lock": "yaml", "poetry.lock": "toml", "uv.lock": "toml", "gopkg.lock": "toml",
  ".coveragerc": "ini", ".pypirc": "ini", ".wgetrc": "ini", ".yarnrc": "ini", ".pydocstyle": "ini", ".pycodestyle": "ini", ".pep8": "ini",
  guardfile: "ruby", capfile: "ruby", thorfile: "ruby", berksfile: "ruby", fastfile: "ruby", dangerfile: "ruby", puppetfile: "ruby",
  ".irbrc": "ruby", ".pryrc": "ruby", pkgbuild: "sh", apkbuild: "sh", ".xinitrc": "sh", ".xprofile": "sh", ".bash_logout": "sh",
  ".zshenv": "sh", ".zlogin": "sh", ".zlogout": "sh", ".kshrc": "sh",
};

/** `requirements.txt`, `requirements-dev.txt`, `constraints.txt` and the `.in` sources of pip-tools. */
const PIP_FILE = /^(requirements|constraints)([-_.][\w.-]*)?\.(txt|in)$/;

/** Language of a path, or null when unknown. */
export function languageFor(path: string): Lang | null {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = NAMES[base];
  if (named) return named;
  if (base.startsWith("dockerfile.")) return "docker";
  if (base.startsWith(".env.")) return "env";
  if (base.startsWith("makefile.")) return "make";
  if (base.startsWith("caddyfile")) return "conf";
  if (PIP_FILE.test(base)) return "pip";
  // `.gitignore`, `.dockerignore`, `.npmignore`, `.prettierignore`...
  if (base.length > 7 && base[0] === "." && base.endsWith("ignore")) return "ignore";
  if (base === "config" && /(^|\/)\.cargo\/config$/.test(path)) return "toml";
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
  /** A second kind of block comment (Pascal `(* *)`). */
  block2?: [string, string];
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
  /** `@name` and `@@name` are keywords (CSS at-rules, Dart / Scala / Zig annotations, Prisma attributes). */
  atrule?: boolean;
  /** `name!` is a function call too (Julia). */
  bang?: boolean;
  /** `:name` is a field (Elixir and Crystal atoms). */
  atom?: boolean;
  /** Numbers of the language that `NUMBER` does not cover (Verilog `8'hFF`, VHDL `16#FF#`). Tried first, from the start of the number. */
  num?: RegExp;
  /** Matches at the start of the trimmed line (attributes, decorators, preprocessor lines). */
  meta?: RegExp;
  /** Matches at the start of the trimmed line: the whole line is a comment (Perl POD, Visual Basic `Rem`). */
  com?: RegExp;
}

const C_KW = "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while NULL true false bool";
const CPP_KW = `${C_KW} alignas alignof and asm catch class constexpr const_cast decltype delete dynamic_cast explicit export final friend mutable namespace new noexcept nullptr operator or override private protected public reinterpret_cast static_assert static_cast template this throw try typeid typename using virtual`;
const CS_KW = "abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in init int interface internal is lock long namespace new null object operator out override params partial private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile where while yield";
const OBJC_KW = `${C_KW} self super id nil Nil YES NO BOOL SEL IMP instancetype nonatomic strong weak copy assign readonly readwrite atomic retain nullable nonnull`;
const GLSL_KW = `${C_KW} fn let var struct array ptr alias override uniform varying attribute in out inout layout precision highp mediump lowp discard flat smooth centroid sampler2D sampler3D samplerCube vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 f32 i32 u32 f16 cbuffer Texture2D SamplerState float2 float3 float4 float4x4 int2 int3 int4 uint2 uint3 uint4`;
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
  dart: {
    kw: words("abstract as assert async await base break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in interface is late library mixin new null of on operator part required rethrow return sealed set show static super switch sync this throw true try typedef var void when while with yield int double bool num"),
    line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, atrule: true,
  },
  scala: {
    kw: words("abstract case catch class def do else enum export extends false final finally for forSome given if implicit import lazy match new null object override package private protected return sealed super this throw trait true try type using val var while with yield opaque inline transparent open then"),
    line: ["//"], block: ["/*", "*/"], quotes: '"', types: true, calls: true, fields: true, atrule: true,
  },
  r: {
    kw: words("if else repeat while function for next break TRUE FALSE NULL NA NA_integer_ NA_real_ NA_character_ Inf NaN in"),
    line: ["#"], quotes: "\"'`", calls: true,
  },
  perl: {
    kw: words("my our local state sub if elsif else unless while until for foreach do return last next redo goto use no package require BEGIN END __PACKAGE__ __FILE__ __LINE__ print say printf die warn eval and or not xor lt gt le ge eq ne cmp x qw qq q qr undef defined ref bless wantarray"),
    line: ["#"], quotes: "\"'", calls: true, arrow: true, dollar: true, com: /^=[A-Za-z]/,
  },
  haskell: {
    kw: words("case class data default deriving do else family forall foreign if import in infix infixl infixr instance let module newtype of qualified then type where as hiding mdo proc rec True False"),
    line: ["--"], block: ["{-", "-}"], quotes: '"', types: true, meta: /^\{-#/,
  },
  elixir: {
    kw: words("def defp defmodule defmacro defmacrop defstruct defprotocol defimpl defdelegate defguard defexception defoverridable do end fn if else unless cond case with when for in import alias use require quote unquote raise reraise try rescue catch after receive true false nil and or not super"),
    line: ["#"], quotes: "\"'", types: true, calls: true, fields: true, atrule: true, atom: true,
  },
  erlang: {
    kw: words("after and andalso band begin bnot bor bsl bsr bxor case catch cond div end fun if let not of or orelse receive rem try when xor true false"),
    line: ["%"], quotes: "\"'", calls: true,
    meta: /^-(module|export|export_type|import|include|include_lib|define|record|spec|type|opaque|behaviou?r|callback|ifdef|ifndef|if|else|endif|undef|compile|on_load|vsn|author|doc|moduledoc)\b/,
  },
  ocaml: {
    kw: words("and as assert asr begin class constraint do done downto else end exception external false for fun function functor if in include inherit initializer land lazy let lor lsl lsr lxor match method mod module mutable new nonrec object of open or private rec sig struct then to true try type val virtual when while with int float bool string char unit"),
    line: [], block: ["(*", "*)"], quotes: '"', types: true,
  },
  fsharp: {
    kw: words("abstract and as assert base begin class default delegate do done downcast downto elif else end exception extern false finally fixed for fun function global if in inherit inline interface internal lazy let match member module mutable namespace new null of open or override private public rec return select sig static struct then to true try type upcast use val void when while with yield async task int float bool string char unit obj byte decimal"),
    line: ["//"], block: ["(*", "*)"], quotes: '"', types: true, meta: /^\[<.*>\]\s*$/,
  },
  julia: {
    kw: words("abstract baremodule begin break catch const continue do else elseif end export false finally for function global if import in isa let local macro module mutable nothing missing primitive quote return struct true try type using where while"),
    line: ["#"], block: ["#=", "=#"], quotes: '"', types: true, calls: true, fields: true, atrule: true, bang: true,
  },
  zig: {
    kw: words("addrspace align allowzero and anyframe anytype asm async await break callconv catch comptime const continue defer else enum errdefer error export extern false fn for if inline linksection noalias nosuspend null opaque or orelse packed pub resume return struct suspend switch test threadlocal true try undefined union unreachable usingnamespace var volatile while"),
    line: ["//"], quotes: "\"'", types: true, calls: true, fields: true, atrule: true,
  },
  nim: {
    kw: words("addr and as asm bind block break case cast concept const continue converter defer discard distinct div do elif else end enum except export finally for from func if import in include interface is isnot iterator let macro method mixin mod nil not notin object of or out proc ptr raise ref return shl shr static template try tuple type using var when while xor yield true false"),
    line: ["#"], block: ["#[", "]#"], quotes: "\"'", types: true, calls: true, fields: true,
  },
  crystal: {
    kw: words("abstract alias annotation as asm begin break case class def do else elsif end ensure enum extend false for fun if in include instance_sizeof lib macro module next nil of out pointerof private protected require rescue return select self sizeof struct super then true type typeof union uninitialized unless until verbatim when while with yield"),
    line: ["#"], quotes: "\"'", types: true, calls: true, fields: true, atom: true, meta: /^@\[/,
  },
  vb: {
    kw: words("addhandler addressof alias and andalso as boolean byref byte byval call case catch cbool cbyte cchar cdate cdbl cdec char cint class clng cobj const continue csbyte cshort csng cstr ctype cuint culng cushort date decimal declare default delegate dim directcast do double each else elseif end enum erase error event exit false finally for friend function get gettype global gosub goto handles if implements imports in inherits integer interface is isnot let lib like long loop me mod module mustinherit mustoverride mybase myclass namespace narrowing new next not nothing notinheritable notoverridable object of on operator option optional or orelse out overloads overridable overrides paramarray partial private property protected public raiseevent readonly redim removehandler resume return sbyte select set shadows shared short single static step stop string structure sub synclock then throw to true try trycast typeof uinteger ulong ushort using variant wend when while widening with withevents writeonly xor"),
    ci: true, line: ["'"], quotes: '"', fields: true, meta: /^#\s*\w+/, com: /^rem(\s|$)/i,
  },
  objc: {
    kw: words(OBJC_KW), line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true, arrow: true, atrule: true, meta: /^#\s*\w+/,
  },
  fortran: {
    kw: words("allocatable allocate assign associate block call case character class close common complex contains continue cycle data deallocate default dimension do double else elseif elsewhere end endif enddo endfunction endmodule endprogram endsubroutine endtype endselect entry equivalence exit external final forall format function go goto if implicit import in include inout integer intent interface intrinsic kind len logical module namelist none nullify only open operator optional out parameter pointer precision print private procedure program public pure read real recursive result return rewind save select sequence stop subroutine target then to type use value where while write"),
    ci: true, line: ["!"], quotes: "\"'", calls: true,
  },
  pascal: {
    kw: words("and array as asm begin case class const constructor destructor div do downto else end except exports false file finalization finally for function goto if implementation in inherited initialization inline interface is label library mod nil not object of on or out packed private procedure program property protected public published raise record repeat resourcestring set shl shr string then threadvar to true try type unit until uses var virtual while with xor"),
    ci: true, line: ["//"], block: ["{", "}"], block2: ["(*", "*)"], quotes: "'", calls: true, fields: true,
  },
  verilog: {
    kw: words("always always_comb always_ff always_latch and assign automatic begin break case casex casez class clocking const continue default disable do else end endcase endclass endclocking endfunction endgenerate endinterface endmodule endpackage endprimitive endprogram endproperty endtask enum event final for force forever fork function generate genvar if iff import initial inout input int integer interface join join_any join_none local localparam logic module modport negedge new nor not or output package packed parameter posedge primitive priority program property pure real reg release repeat return signed static string struct supply0 supply1 task this time tri typedef union unique unsigned var virtual void wait wand while wire wor xnor xor"),
    line: ["//"], block: ["/*", "*/"], quotes: '"', calls: true, fields: true, meta: /^`\w+/,
    num: /^(?:(?:\d[\d_]*)?'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ_?]+|'[01xXzZ])/,
  },
  vhdl: {
    kw: words("abs access after alias all and architecture array assert attribute begin block body buffer bus case component configuration constant disconnect downto else elsif end entity exit file for function generate generic group guarded if impure in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open or others out package port postponed procedure process pure range record register reject rem report return rol ror select severity signal shared sla sll sra srl subtype then to transport type unaffected units until use variable wait when while with xnor xor true false std_logic std_logic_vector std_ulogic integer boolean bit bit_vector natural positive unsigned signed string"),
    ci: true, line: ["--"], block: ["/*", "*/"], quotes: '"', num: /^\d+#[0-9a-fA-F_.]+#/,
  },
  sol: {
    kw: words("abstract address anonymous as assembly bool break bytes calldata catch constant constructor continue contract delete do else emit enum error event external fallback false for from function if immutable import indexed interface internal is library mapping memory modifier new override payable pragma private public pure receive return returns storage string struct this throw true try type unchecked using view virtual while int uint int8 int16 int32 int64 int128 int256 uint8 uint16 uint32 uint64 uint128 uint256 bytes4 bytes32"),
    line: ["//"], block: ["/*", "*/"], quotes: "\"'", types: true, calls: true, fields: true,
  },
  proto: {
    kw: words("syntax edition package import option message enum service rpc returns stream oneof map repeated optional required reserved extensions extend group to max true false public weak double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes struct exception namespace typedef const include list set binary i16 i32 i64 byte void throws oneway"),
    line: ["//", "#"], block: ["/*", "*/"], quotes: "\"'", types: true,
  },
  graphql: {
    kw: words("query mutation subscription fragment on type interface union enum input scalar schema extend directive implements repeatable true false null"),
    line: ["#"], quotes: '"', types: true, calls: true, atrule: true, dollar: true,
  },
  prisma: {
    kw: words("model enum datasource generator type view true false null"),
    line: ["//"], quotes: '"', types: true, calls: true, atrule: true,
  },
  nix: {
    kw: words("let in if then else with rec inherit assert import or true false null"),
    line: ["#"], block: ["/*", "*/"], quotes: '"', fields: true, dollar: true,
  },
  cmake: {
    kw: words("if elseif else endif foreach endforeach while endwhile function endfunction macro endmacro block endblock return break continue and or not strequal matches defined exists in_list on off true false private public interface static shared required components"),
    ci: true, line: ["#"], block: ["#[[", "]]"], quotes: '"', calls: true, dollar: true,
  },
  vim: {
    kw: words("function endfunction def enddef if elseif else endif for endfor while endwhile let unlet const set setlocal setglobal call return echo echom echoerr execute try catch finally endtry throw autocmd augroup command nnoremap nmap inoremap imap vnoremap vmap xnoremap noremap map nunmap unmap syntax highlight source runtime filetype plugin colorscheme import export finish break continue true false"),
    line: [], quotes: "\"'", calls: true, com: /^"/,
  },
  tcl: {
    kw: words("proc set unset if else elseif for foreach while switch default return break continue expr puts incr list lappend lindex llength lrange lsort string namespace variable global upvar uplevel eval catch try finally source package require array dict after after_idle format scan regexp regsub open close gets read file exec exit"),
    line: ["#"], quotes: '"', dollar: true,
  },
  awk: {
    kw: words("BEGIN END BEGINFILE ENDFILE if else while for do break continue next nextfile exit return function func delete in getline print printf"),
    line: ["#"], quotes: '"', calls: true, dollar: true,
  },
  cabal: {
    kw: words("if else flag library executable test-suite benchmark common import source-repository true false True False"),
    line: ["--"], quotes: '"',
  },
  jsonnet: {
    kw: words("local function if then else for in import importstr importbin error assert self super true false null tailstrict"),
    line: ["//", "#"], block: ["/*", "*/"], quotes: "\"'", calls: true, fields: true,
  },
  glsl: {
    kw: words(GLSL_KW), line: ["//"], block: ["/*", "*/"], quotes: '"', types: true, calls: true, fields: true, atrule: true, meta: /^#\s*\w+/,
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
    case "lisp":
      return tokenizeLisp(text);
    case "asm":
      return tokenizeAsm(text);
    case "tex":
      return tokenizeTex(text);
    case "rst":
      return tokenizeRst(text);
    case "adoc":
      return tokenizeAdoc(text);
    case "org":
      return tokenizeOrg(text);
    case "diff":
      return tokenizeDiff(text);
    case "csv":
    case "tsv":
      return tokenizeTable(lang, text);
    case "log":
      return tokenizeLog(text);
    case "conf":
      return tokenizeConf(text);
    case "pip":
      return tokenizePip(text);
    case "ignore":
      return tokenizeIgnore(text);
  }
  const spec = SPECS[lang];
  if (!spec) return [];
  const out: Token[] = [];
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;

  if (spec.meta && spec.meta.test(trimmed)) return [{ start: lead, end: text.length, kind: "meta" }];
  if (spec.com && spec.com.test(trimmed)) return [{ start: lead, end: text.length, kind: "com" }];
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
const WORD_START_HASH = new Set<Lang>(["sh", "yaml", "make", "docker", "tcl"]);

function scan(spec: Spec, text: string, from: number, lang: Lang): Token[] {
  const out: Token[] = [];
  const n = text.length;
  let i = from;
  // YAML / TOML keys and JSON keys are fields
  let keyEnd = -1;
  if (lang === "yaml" || lang === "cabal") {
    const m = /^(\s*(?:-\s+)?)([A-Za-z0-9_.\-/"']+)\s*:(\s|$)/.exec(text.slice(i));
    if (m) {
      const s = i + m[1].length;
      keyEnd = s + m[2].length;
      out.push({ start: s, end: keyEnd, kind: "field" });
      i = keyEnd;
    }
  } else if (lang === "toml" || lang === "hcl" || lang === "nix") {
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
    const block = spec.block && text.startsWith(spec.block[0], i) ? spec.block : spec.block2 && text.startsWith(spec.block2[0], i) ? spec.block2 : undefined;
    if (block) {
      const close = text.indexOf(block[1], i + block[0].length);
      const end = close < 0 ? n : close + block[1].length;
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
      const m = /^@@?[\w-]+/.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "kw" });
        i += m[0].length;
        continue;
      }
    }
    // numbers
    const prev = i > 0 ? text[i - 1] : " ";
    if (spec.num && (isDigit(c) || c === "'") && !isIdChar(prev)) {
      const m = spec.num.exec(text.slice(i));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "num" });
        i += m[0].length;
        continue;
      }
    }
    if (spec.atom && c === ":" && /[A-Za-z_]/.test(text[i + 1] ?? "") && !isIdChar(prev) && prev !== ":") {
      const m = /^:[A-Za-z_]\w*[?!]?/.exec(text.slice(i)) as RegExpExecArray;
      out.push({ start: i, end: i + m[0].length, kind: "field" });
      i += m[0].length;
      continue;
    }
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
      } else if (spec.calls && (text[j] === "(" || ((lang === "rust" || spec.bang) && text[j] === "!" && text[j + 1] !== "="))) {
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

// ------------------------------------------------------------------------------------------ small helpers

/** Adds a token only where no earlier one covers the same characters; the matches of later patterns fill the gaps. */
function filler(out: Token[]): (start: number, end: number, kind: TokenKind) => void {
  return (start, end, kind) => {
    if (end > start && !out.some((o) => start < o.end && o.start < end)) out.push({ start, end, kind });
  };
}

/** Adds the tokens of every match of `re` (a global regex). `group` picks a capture group, 0 the whole match. */
function fillMatches(add: ReturnType<typeof filler>, text: string, re: RegExp, kind: TokenKind, group = 0): void {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const part = m[group];
    if (part) add(m.index + (group ? m[0].indexOf(part) : 0), m.index + (group ? m[0].indexOf(part) : 0) + part.length, kind);
  }
}

const whole = (text: string, kind: TokenKind, from = 0): Token[] => [{ start: from, end: text.length, kind }];

// ------------------------------------------------------------------------------------------ Lisp, Scheme, Clojure, Racket

const LISP_KW = words("def defn defn- defmacro defmulti defmethod defprotocol defrecord deftype defstruct defonce defun defvar defparameter defconstant defgeneric defclass defsyntax define define-syntax define-record-type define-values lambda fn let let* letrec letfn if cond case when unless do begin loop recur ns require import use in-package module quote quasiquote unquote setq setf set! and or not progn try catch finally throw nil t true false else for doseq dotimes while");
const LISP_DEFINER = /^(def[\w-]*|define[\w-]*)$/;
const LISP_NUMBER = /^[-+]?(\d[\d_]*(\.\d+)?([eE][-+]?\d+)?|0[xX][0-9a-fA-F]+|\d+\/\d+)[NMLf]?$/;

/** One line of a Lisp: `;` comments, strings, `:keywords`, numbers, special forms, the head of a list is a function and the name after a `def...` too. */
function tokenizeLisp(text: string): Token[] {
  const out: Token[] = [];
  const n = text.length;
  let i = 0;
  let prevAtom = "";
  let afterOpen = false;
  while (i < n) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === ";") {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    if (c === "#" && text[i + 1] === "|") {
      const close = text.indexOf("|#", i + 2);
      const end = close < 0 ? n : close + 2;
      out.push({ start: i, end, kind: "com" });
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const end = Math.min(n, j + 1);
      out.push({ start: i, end, kind: "str" });
      i = end;
      afterOpen = false;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      afterOpen = c === "(";
      i++;
      continue;
    }
    if (c === ")" || c === "]" || c === "}" || c === "'" || c === "`" || c === "," || c === "@" || c === "^" || c === "~") {
      afterOpen = false;
      i++;
      continue;
    }
    const chr = /^#?\\(?:[A-Za-z]+|.)/.exec(text.slice(i, i + 20));
    if (chr) {
      out.push({ start: i, end: i + chr[0].length, kind: "str" });
      i += chr[0].length;
      afterOpen = false;
      continue;
    }
    const m = /^[^\s()[\]{}",;'`]+/.exec(text.slice(i, i + 200));
    if (!m) {
      i++;
      continue;
    }
    const atom = m[0];
    let kind: TokenKind | undefined;
    if (LISP_NUMBER.test(atom)) kind = "num";
    else if (atom[0] === ":" || atom.startsWith("#:")) kind = "field";
    else if (atom === "#t" || atom === "#f" || atom === "#true" || atom === "#false") kind = "kw";
    else if (atom.startsWith("#lang") || atom.startsWith("#!")) kind = "meta";
    else if (atom[0] === "&" || LISP_KW.has(atom)) kind = "kw";
    else if (LISP_DEFINER.test(prevAtom) || afterOpen) kind = "fn";
    if (kind) out.push({ start: i, end: i + atom.length, kind });
    prevAtom = atom;
    afterOpen = false;
    i += atom.length;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ assembly

const ASM_REGISTER = /^(?:[re]?[abcd]x|[abcd][lh]|[re]?[sd]il?|[re]?[sb]pl?|r\d{1,2}[dwb]?|[xyz]mm\d{1,2}|st\d?|[cdefgs]s|[re]?ip|[xwbhsdqv]\d{1,2}|sp|lr|pc|fp|wzr|xzr|a[0-7]|t[0-6]|s(?:1[01]|\d)|zero|ra|gp|tp)$/i;
const ASM_NUMBER = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|[0-9][0-9a-fA-F_]*[hH]\b|\d[\d_]*(\.\d+)?)/;
const ASM_PREPROCESSOR = /^(#\s*(include|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|error|warning)\b|%(define|xdefine|macro|endmacro|if|ifdef|ifndef|elif|else|endif|include|rep|endrep|assign|undef)\b)/;

/** One line of assembly (x86 Intel and AT&T, ARM, RISC-V): labels, the mnemonic or directive that starts a statement, registers, immediates and comments. */
function tokenizeAsm(text: string): Token[] {
  const out: Token[] = [];
  const n = text.length;
  const trimmed = text.trimStart();
  const lead = n - trimmed.length;
  if (ASM_PREPROCESSOR.test(trimmed)) return whole(text, "meta", lead);
  let i = 0;
  let expectOp = true;
  const label = /^\s*([A-Za-z_.$@?][\w.$@?]*|\d+)\s*:(?!:)/.exec(text);
  if (label) {
    const s = label[0].indexOf(label[1]);
    out.push({ start: s, end: s + label[1].length, kind: "type" });
    i = label[0].length;
  }
  while (i < n) {
    const c = text[i];
    const prev = i > 0 ? text[i - 1] : " ";
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === ";" || text.startsWith("//", i) || (c === "@" && (i === lead || /\s/.test(prev))) || (c === "#" && (i === lead || /[\s#]/.test(text[i + 1] ?? " ")))) {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? n : close + 2;
      out.push({ start: i, end, kind: "com" });
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      const end = Math.min(n, j + 1);
      out.push({ start: i, end, kind: "str" });
      i = end;
      expectOp = false;
      continue;
    }
    if (c === "#" || c === "$") {
      const imm = /^[#$]-?(0[xX][0-9a-fA-F_]+|\d+)/.exec(text.slice(i, i + 40));
      if (imm) {
        out.push({ start: i, end: i + imm[0].length, kind: "num" });
        i += imm[0].length;
        continue;
      }
    }
    if (c === "%") {
      const reg = /^%[A-Za-z][A-Za-z0-9]*/.exec(text.slice(i, i + 20));
      if (reg) {
        out.push({ start: i, end: i + reg[0].length, kind: "field" });
        i += reg[0].length;
        continue;
      }
    }
    if (isDigit(c) && !isIdChar(prev)) {
      const m = ASM_NUMBER.exec(text.slice(i, i + 40));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "num" });
        i += m[0].length;
        expectOp = false;
        continue;
      }
    }
    if (c === "." && expectOp && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
      const m = /^\.[\w.]+/.exec(text.slice(i, i + 40)) as RegExpExecArray;
      out.push({ start: i, end: i + m[0].length, kind: "kw" });
      i += m[0].length;
      expectOp = false;
      continue;
    }
    if (/[A-Za-z_]/.test(c) && !isIdChar(prev)) {
      const m = /^[A-Za-z_][\w$.?]*/.exec(text.slice(i, i + 80)) as RegExpExecArray;
      if (expectOp) out.push({ start: i, end: i + m[0].length, kind: "kw" });
      else if (ASM_REGISTER.test(m[0])) out.push({ start: i, end: i + m[0].length, kind: "field" });
      expectOp = false;
      i += m[0].length;
      continue;
    }
    expectOp = false;
    i++;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ LaTeX and BibTeX

/** Commands whose first braced argument is worth a colour: environment names are types, files and styles strings. */
const TEX_ARG: Record<string, TokenKind> = {
  begin: "type", end: "type", documentclass: "str", usepackage: "str", input: "str", include: "str", includegraphics: "str",
  bibliography: "str", bibliographystyle: "str", label: "field", ref: "field", eqref: "field", cite: "field", citep: "field", citet: "field",
};

/** One line of TeX or BibTeX: `%` comments, `\commands` (keywords) with the argument of `\begin{env}`, `$math$` (a string) and `@entry{key,` / `field = ` of a `.bib`. */
function tokenizeTex(text: string): Token[] {
  const out: Token[] = [];
  const n = text.length;
  let i = 0;
  const entry = /^\s*(@[A-Za-z]+)\s*[{(]\s*([^,\s]*)/.exec(text);
  if (entry) {
    const s = text.indexOf(entry[1]);
    out.push({ start: s, end: s + entry[1].length, kind: "kw" });
    if (entry[2]) out.push({ start: entry[0].length - entry[2].length, end: entry[0].length, kind: "type" });
    i = entry[0].length;
  } else {
    const field = /^\s*([A-Za-z][\w-]*)\s*=(?=\s*[{"\d])/.exec(text);
    if (field) {
      const s = text.indexOf(field[1]);
      out.push({ start: s, end: s + field[1].length, kind: "field" });
      i = field[0].length;
    }
  }
  while (i < n) {
    const c = text[i];
    if (c === "%") {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    if (c === "\\") {
      const m = /^\\([A-Za-z@]+\*?)/.exec(text.slice(i, i + 80));
      if (!m) {
        i += 2;
        continue;
      }
      out.push({ start: i, end: i + m[0].length, kind: "kw" });
      i += m[0].length;
      const argKind = TEX_ARG[m[1].replace("*", "")];
      if (argKind) {
        const arg = /^\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/.exec(text.slice(i, i + 200));
        if (arg && arg[1]) {
          const s = i + arg[0].length - 1 - arg[1].length;
          out.push({ start: s, end: s + arg[1].length, kind: argKind });
          i += arg[0].length;
        }
      }
      continue;
    }
    if (c === "$") {
      const dbl = text[i + 1] === "$";
      let j = i + (dbl ? 2 : 1);
      while (j < n && text[j] !== "$") j += text[j] === "\\" ? 2 : 1;
      const end = j >= n ? n : Math.min(n, j + (dbl ? 2 : 1));
      out.push({ start: i, end, kind: "str" });
      i = end;
      continue;
    }
    i++;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ reStructuredText, AsciiDoc, Org

/** One line of reStructuredText: directives and comments after `..`, heading underlines, `:fields:`, bullets and inline literals, roles and links. */
function tokenizeRst(text: string): Token[] {
  if (/^([=\-`:'"~^_*+#<>.])\1{3,}\s*$/.test(text)) return whole(text, "kw");
  const directive = /^\s*\.\.\s+([\w:+-]+::)/.exec(text);
  if (directive) {
    const s = text.indexOf(directive[1]);
    return ([{ start: s, end: s + directive[1].length, kind: "kw" }] as Token[]).concat(rstInline(text, directive[0].length));
  }
  if (/^\s*\.\.\s+_[^:]+:/.test(text) || /^\s*\.\.\s+\[[^\]]+\]/.test(text)) return whole(text, "meta", text.length - text.trimStart().length);
  if (/^\s*\.\.(\s|$)/.test(text)) return whole(text, "com", text.length - text.trimStart().length);
  const out: Token[] = [];
  let from = 0;
  const field = /^\s*(:[\w .-]+:)(\s|$)/.exec(text);
  const bullet = /^\s*([-*+]|\d+\.|#\.)\s/.exec(text);
  if (field) {
    const s = text.indexOf(field[1]);
    out.push({ start: s, end: s + field[1].length, kind: "field" });
    from = s + field[1].length;
  } else if (bullet) {
    out.push({ start: bullet[0].length - bullet[1].length - 1, end: bullet[0].length - 1, kind: "kw" });
    from = bullet[0].length;
  }
  return out.concat(rstInline(text, from));
}

function rstInline(text: string, from: number): Token[] {
  const out: Token[] = [];
  const add = filler(out);
  const rest = text.slice(from);
  const shift = (re: RegExp, kind: TokenKind, group = 0): void => {
    const tmp: Token[] = [];
    fillMatches(filler(tmp), rest, re, kind, group);
    for (const t of tmp) add(t.start + from, t.end + from, t.kind);
  };
  shift(/``[^`]+``/g, "str");
  shift(/:[\w:+-]+:(?=`)/g, "field");
  shift(/`[^`]+`_{1,2}/g, "fn");
  shift(/`[^`]+`/g, "str");
  shift(/\*\*[^*]+\*\*/g, "kw");
  return out.sort((a, b) => a.start - b.start);
}

/** One line of AsciiDoc: `=` headings, `//` comments, block delimiters and `[attributes]`, `:attribute:` entries, list markers, macros, `*bold*` and `` `code` ``. */
function tokenizeAdoc(text: string): Token[] {
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;
  if (trimmed.startsWith("//")) return whole(text, "com", lead);
  if (/^(=|#){1,6}\s/.test(text)) return whole(text, "kw");
  if (/^(-{2,}|={4,}|\.{4,}|_{4,}|\*{4,}|\+{4,}|\|={3,})\s*$/.test(text)) return whole(text, "meta");
  if (/^\[[^\]]*\]\s*$/.test(text)) return whole(text, "meta");
  if (/^\.[A-Za-z0-9]/.test(text)) return whole(text, "type");
  const out: Token[] = [];
  const attr = /^:([\w-]+!?):/.exec(text);
  if (attr) out.push({ start: 0, end: attr[0].length, kind: "field" });
  const bullet = /^\s*(\*{1,5}|-|\.{1,5}|\d+\.)\s/.exec(text);
  if (bullet) out.push({ start: bullet[0].length - bullet[1].length - 1, end: bullet[0].length - 1, kind: "kw" });
  const add = filler(out);
  fillMatches(add, text, /`[^`]+`/g, "str");
  fillMatches(add, text, /\b(?:link|xref|image|include|ifdef|ifndef|endif|ifeval|kbd|btn|footnote)::?[^\s[]*\[[^\]]*\]/g, "fn");
  fillMatches(add, text, /https?:\/\/[^\s[]+\[[^\]]*\]/g, "fn");
  fillMatches(add, text, /<<[^>]+>>/g, "str");
  fillMatches(add, text, /\{[\w-]+\}/g, "meta");
  fillMatches(add, text, /\*[^\s*][^*]*\*/g, "kw");
  return out.sort((a, b) => a.start - b.start);
}

const ORG_TODO = /^(TODO|DONE|NEXT|WAIT|WAITING|HOLD|CANCELLED|CANCELED|STARTED)\b/;

/** One line of an Org file: headings with their TODO keyword and tags, `#+KEYWORDS`, `#` comments, drawers and properties, planning timestamps, bullets, `=code=`, `~code~` and links. */
function tokenizeOrg(text: string): Token[] {
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;
  const head = /^(\*+)\s+/.exec(text);
  if (head) {
    const out: Token[] = [];
    let at = head[0].length;
    const todo = ORG_TODO.exec(text.slice(at));
    let end = text.length;
    const tags = /\s(:[\w@#%:]+:)\s*$/.exec(text);
    if (tags) end = text.length - tags[0].length + 1;
    if (todo) {
      out.push({ start: 0, end: at, kind: "kw" });
      out.push({ start: at, end: at + todo[0].length, kind: "num" });
      at += todo[0].length;
      if (at < end) out.push({ start: at, end, kind: "kw" });
    } else out.push({ start: 0, end, kind: "kw" });
    if (tags) out.push({ start: end, end: text.length, kind: "meta" });
    return out;
  }
  if (/^#\+/.test(trimmed)) return whole(text, "meta", lead);
  if (/^#(\s|$)/.test(trimmed)) return whole(text, "com", lead);
  if (/^:(PROPERTIES|END|LOGBOOK|RESULTS|[A-Z]+):\s*$/.test(trimmed) && !/^:[A-Z_]+:\s+\S/.test(trimmed)) return whole(text, "meta", lead);
  const out: Token[] = [];
  const prop = /^\s*(:[\w-]+:)(\s|$)/.exec(text);
  if (prop) out.push({ start: lead, end: lead + prop[1].length, kind: "field" });
  const bullet = /^\s*([-+]|\d+[.)])\s/.exec(text);
  if (bullet) out.push({ start: bullet[0].length - bullet[1].length - 1, end: bullet[0].length - 1, kind: "kw" });
  const add = filler(out);
  fillMatches(add, text, /\b(?:CLOSED|SCHEDULED|DEADLINE):/g, "kw");
  fillMatches(add, text, /[<[]\d{4}-\d{2}-\d{2}[^>\]]*[>\]]/g, "num");
  fillMatches(add, text, /\[(?: |X|-)\]/g, "meta");
  fillMatches(add, text, /\[\[[^\]]*\](?:\[[^\]]*\])?\]/g, "fn");
  fillMatches(add, text, /=[^=\s][^=]*=|~[^~\s][^~]*~/g, "str");
  return out.sort((a, b) => a.start - b.start);
}

// ------------------------------------------------------------------------------------------ patches, CSV / TSV, log files

/** One line of a unified or context diff: file headers are metadata, `@@` hunk headers types, added lines strings and removed lines keywords. */
function tokenizeDiff(text: string): Token[] {
  if (/^(diff |index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to)|copy (from|to)|Binary files|\*{15}|\*\*\* )/.test(text)) return whole(text, "meta");
  const hunk = /^@@+[^@]*@@+/.exec(text);
  if (hunk) return ([{ start: 0, end: hunk[0].length, kind: "type" }] as Token[]).concat(hunk[0].length < text.length ? [{ start: hunk[0].length, end: text.length, kind: "fn" }] : []);
  if (text[0] === "+" || (text[0] === ">" && text[1] === " ")) return whole(text, "str");
  if (text[0] === "-" || (text[0] === "<" && text[1] === " ")) return whole(text, "kw");
  if (text[0] === "!" && text[1] === " ") return whole(text, "num");
  if (text[0] === "\\") return whole(text, "com");
  return [];
}

const CELL_WORD = /^(true|false|null|nan|na|n\/a|none|nil|yes|no)$/i;
const CELL_NUMBER = /^[-+]?(\d[\d,_]*(\.\d+)?([eE][-+]?\d+)?|\.\d+)%?$|^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[-+]\d{2}:?\d{2})?)?$/;

/** One line of a CSV or TSV file: quoted cells are strings, numbers and dates numbers, `true` / `null` keywords, and every second cell is a field so that the columns can be told apart. */
function tokenizeTable(lang: "csv" | "tsv", text: string): Token[] {
  const delim = lang === "tsv" ? "\t" : !text.includes(",") && text.includes(";") ? ";" : ",";
  const out: Token[] = [];
  const n = text.length;
  let i = 0;
  let col = 0;
  while (i <= n) {
    let end: number;
    if (text[i] === '"') {
      let j = i + 1;
      while (j < n) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') j += 2;
          else break;
        } else j++;
      }
      const close = Math.min(n, j + 1);
      out.push({ start: i, end: close, kind: "str" });
      const next = text.indexOf(delim, close);
      end = next < 0 ? n : next;
    } else {
      const next = text.indexOf(delim, i);
      end = next < 0 ? n : next;
      let s = i;
      let e = end;
      while (s < e && /\s/.test(text[s])) s++;
      while (e > s && /\s/.test(text[e - 1])) e--;
      if (e > s) {
        const cell = text.slice(s, e);
        if (CELL_NUMBER.test(cell)) out.push({ start: s, end: e, kind: "num" });
        else if (CELL_WORD.test(cell)) out.push({ start: s, end: e, kind: "kw" });
        else if (col % 2 === 1) out.push({ start: s, end: e, kind: "field" });
      }
    }
    i = end + 1;
    col++;
  }
  return out;
}

const LOG_PARTS: [kind: TokenKind, source: string][] = [
  ["meta", String.raw`\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[-+]\d{2}:?\d{2})?|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) {1,2}\d{1,2} \d{2}:\d{2}:\d{2}|\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b`],
  ["kw", String.raw`\b(?:FATAL|CRITICAL|SEVERE|EMERG|ALERT|ERROR|FAILED|FAILURE|PANIC)\b|\[(?:fatal|crit|error|err)\]`],
  ["num", String.raw`\b(?:WARN|WARNING|NOTICE)\b|\[(?:warn|warning|notice)\]`],
  ["str", String.raw`\bINFO\b|\[info\]`],
  ["com", String.raw`\b(?:DEBUG|TRACE|VERBOSE)\b|\[(?:debug|trace)\]`],
  ["str", String.raw`"(?:[^"\\]|\\.)*"`],
  ["type", String.raw`\b(?:[a-z_]\w*\.)+[A-Z]\w*(?:Exception|Error)\b|\[[^\]\s][^\]]{0,60}\]`],
  ["field", String.raw`\b[A-Za-z_][\w.-]*(?==)`],
  ["num", String.raw`\b\d+(?:\.\d+)*[A-Za-z]{0,3}\b|\b0x[0-9a-fA-F]+\b`],
];
const LOG_RE = new RegExp(LOG_PARTS.map(([, src]) => `(${src})`).join("|"), "g");

/** One line of a log file: timestamps are metadata, the level is coloured by severity (ERROR keyword, WARN number, INFO string, DEBUG comment), plus strings, `[thread]`, exception types, `key=` and numbers. Stack frames are comments. */
function tokenizeLog(text: string): Token[] {
  if (/^\s+(at\s|\.\.\.\s\d+\smore)/.test(text)) return whole(text, "com", text.length - text.trimStart().length);
  const out: Token[] = [];
  LOG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LOG_RE.exec(text))) {
    if (m[0].length === 0) {
      LOG_RE.lastIndex++;
      continue;
    }
    let g = 1;
    while (g <= LOG_PARTS.length && m[g] === undefined) g++;
    out.push({ start: m.index, end: m.index + m[0].length, kind: LOG_PARTS[g - 1][0] });
  }
  return out;
}

// ------------------------------------------------------------------------------------------ server configs, pip, ignore files

const CONF_WORDS = /^(on|off|true|false|yes|no|none|all|any|default)$/i;
const CONF_PLACEHOLDER = /^(?:\$\{[^}]*\}|\$[A-Za-z_]\w*|\$\d|%\{[^}]*\}|\{\$?[\w.:-]+\})/;

/** nginx, Apache and Caddy: `#` comments, `<Section>` tags, the directive that starts a statement (an address in Caddy is a type), `$variables`, `%{VARS}`, `{placeholders}`, strings and numbers with units. */
function tokenizeConf(text: string): Token[] {
  const n = text.length;
  const trimmed = text.trimStart();
  const lead = n - trimmed.length;
  if (trimmed[0] === "#") return whole(text, "com", lead);
  const out: Token[] = [];
  let i = lead;
  const tag = /^<\/?[A-Za-z][\w:-]*/.exec(trimmed);
  if (tag) {
    out.push({ start: i, end: i + tag[0].length, kind: "kw" });
    i += tag[0].length;
  } else {
    const first = /^[^\s{};#"']+/.exec(trimmed);
    if (first) {
      out.push({ start: i, end: i + first[0].length, kind: /^[A-Za-z_]\w*$/.test(first[0]) ? "kw" : "type" });
      i += first[0].length;
    }
  }
  while (i < n) {
    const c = text[i];
    const prev = i > 0 ? text[i - 1] : " ";
    if (c === "#" && /\s/.test(prev)) {
      out.push({ start: i, end: n, kind: "com" });
      break;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      const end = Math.min(n, j + 1);
      out.push({ start: i, end, kind: "str" });
      i = end;
      continue;
    }
    if (c === "$" || c === "%" || c === "{") {
      const m = CONF_PLACEHOLDER.exec(text.slice(i, i + 120));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "field" });
        i += m[0].length;
        continue;
      }
    }
    if (c === ">" && tag) {
      out.push({ start: i, end: i + 1, kind: "kw" });
      i++;
      continue;
    }
    if (isDigit(c) && !isIdChar(prev) && prev !== "." && prev !== "-") {
      const m = /^\d+(?:\.\d+){2,3}/.exec(text.slice(i, i + 40)) ?? NUMBER.exec(text.slice(i, i + 40));
      if (m) {
        out.push({ start: i, end: i + m[0].length, kind: "num" });
        i += m[0].length;
        continue;
      }
    }
    if (isIdStart(c) && !isIdChar(prev)) {
      let j = i + 1;
      while (j < n && isIdChar(text[j])) j++;
      if (CONF_WORDS.test(text.slice(i, j)) && !/[\w./-]/.test(text[j] ?? " ")) out.push({ start: i, end: j, kind: "kw" });
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/** One line of a pip requirements file: comments, options (`-r`, `--index-url`), the package name, its extras, version numbers, `@ url` references and environment markers. */
function tokenizePip(text: string): Token[] {
  const trimmed = text.trimStart();
  const lead = text.length - trimmed.length;
  if (trimmed[0] === "#") return whole(text, "com", lead);
  const out: Token[] = [];
  const add = filler(out);
  const com = /\s#.*$/.exec(text);
  const code = com ? text.slice(0, com.index) : text;
  if (com) add(com.index + 1, text.length, "com");
  fillMatches(add, code, /(?:^|\s)(--?[A-Za-z][\w-]*)/g, "kw", 1);
  const opt = /^\s*--?[A-Za-z][\w-]*[\s=]+(\S.*?)\s*$/.exec(code);
  if (opt) add(code.indexOf(opt[1], code.indexOf("-")), code.indexOf(opt[1], code.indexOf("-")) + opt[1].length, "str");
  const url = /^\s*(?:git\+|hg\+|svn\+|bzr\+)?(?:https?|ssh|file|git):\/\/\S+|^\s*\.{0,2}\/\S+/.exec(code);
  if (url) add(url[0].length - url[0].trimStart().length, url[0].length, "str");
  const name = /^\s*([A-Za-z0-9][\w.-]*)(\[[^\]]*\])?/.exec(code);
  if (name && !opt && !url) {
    add(name[0].indexOf(name[1]), name[0].indexOf(name[1]) + name[1].length, "field");
    if (name[2]) add(name[0].length - name[2].length, name[0].length, "type");
  }
  fillMatches(add, code, /(?:===?|~=|!=|<=?|>=?)\s*([\w.*+!-]+)/g, "num", 1);
  fillMatches(add, code, /\s@\s*(\S+)/g, "str", 1);
  fillMatches(add, code, /;.*$/g, "meta");
  return out.sort((a, b) => a.start - b.start);
}

/** One line of a `.dockerignore`, `.npmignore`, `.gitattributes` or `CODEOWNERS`: comments, the `!` of a negated pattern, wildcards in the pattern, `@owners`, and the attributes after the pattern. */
function tokenizeIgnore(text: string): Token[] {
  const n = text.length;
  const trimmed = text.trimStart();
  const lead = n - trimmed.length;
  if (trimmed.length === 0 || trimmed[0] === "#") return trimmed.length === 0 ? [] : whole(text, "com", lead);
  const out: Token[] = [];
  let i = lead;
  if (text[i] === "!") {
    out.push({ start: i, end: i + 1, kind: "kw" });
    i++;
  }
  // the pattern: up to the first space that is not escaped
  let end = i;
  while (end < n && !(/\s/.test(text[end]) && text[end - 1] !== "\\")) end++;
  const wild = /\*\*|\*|\?|\[[^\]\s]*\]/g;
  const pattern = text.slice(i, end);
  let m: RegExpExecArray | null;
  while ((m = wild.exec(pattern))) out.push({ start: i + m.index, end: i + m.index + m[0].length, kind: "meta" });
  const word = /\S+/g;
  word.lastIndex = end;
  while ((m = word.exec(text))) {
    const w = m[0];
    const s = m.index;
    if (w[0] === "#") {
      out.push({ start: s, end: n, kind: "com" });
      break;
    }
    const kv = /^([-!]?[\w.-]+)=(.*)$/.exec(w);
    if (w.includes("@")) out.push({ start: s, end: s + w.length, kind: "field" });
    else if (kv) {
      out.push({ start: s, end: s + kv[1].length, kind: "field" });
      if (kv[2]) out.push({ start: s + kv[1].length + 1, end: s + w.length, kind: "str" });
    } else if (/^[-!]?[\w.-]+$/.test(w)) out.push({ start: s, end: s + w.length, kind: "kw" });
  }
  return out;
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
