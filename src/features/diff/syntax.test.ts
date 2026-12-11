// @vitest-environment node
import { describe, expect, it } from "vitest";
import { languageFor, segmentsOf, tokenize, type Lang, type Token } from "./syntax";

const kinds = (lang: Lang, text: string) => tokenize(lang, text).map((t) => `${t.kind}:${text.slice(t.start, t.end)}`);

describe("languageFor", () => {
  it("maps common extensions", () => {
    expect(languageFor("src/a/b.rs")).toBe("rust");
    expect(languageFor("x.tsx")).toBe("ts");
    expect(languageFor("Cargo.toml")).toBe("toml");
    expect(languageFor("a/.github/ci.yml")).toBe("yaml");
    expect(languageFor("Makefile")).toBe("make");
    expect(languageFor("photo.png")).toBeNull();
    expect(languageFor("LICENSE")).toBeNull();
  });
});

describe("tokenize", () => {
  it("colours rust keywords, functions, strings and numbers", () => {
    expect(kinds("rust", 'pub async fn create(x: u32) -> Result<()> { let a = "hi"; 42 }')).toEqual(
      expect.arrayContaining(["kw:pub", "kw:async", "kw:fn", "fn:create", "kw:let", 'str:"hi"', "num:42", "type:Result"]),
    );
  });
  it("handles line comments and does not tokenise inside them", () => {
    expect(kinds("rust", "let a = 1; // fn x()")).toEqual(["kw:let", "num:1", "com:// fn x()"]);
  });
  it("handles block comments and continuation lines", () => {
    expect(kinds("ts", "a /* b */ c")).toEqual(["com:/* b */"]);
    expect(kinds("ts", "   * @param x")).toEqual(["com:* @param x"]);
    expect(kinds("ts", "   */")).toEqual(["com:*/"]);
  });
  it("handles escaped quotes", () => {
    expect(kinds("ts", 'const s = "a\\"b";')).toEqual(["kw:const", 'str:"a\\"b"']);
  });
  it("marks json keys as fields", () => {
    expect(kinds("json", '  "name": "x", "n": 3, "ok": true')).toEqual(['field:"name"', 'str:"x"', 'field:"n"', "num:3", 'field:"ok"', "kw:true"]);
  });
  it("toml sections and keys", () => {
    expect(kinds("toml", "[dependencies]")).toEqual(["type:[dependencies]"]);
    expect(kinds("toml", 'axum = "0.7"')).toEqual(["field:axum", 'str:"0.7"']);
  });
  it("yaml keys and comments", () => {
    expect(kinds("yaml", "  runs-on: ubuntu-latest # c")).toEqual(["field:runs-on", "com:# c"]);
  });
  it("sql keywords are case insensitive", () => {
    expect(kinds("sql", "CREATE table t (id int NOT NULL);")).toEqual(expect.arrayContaining(["kw:CREATE", "kw:table", "kw:NOT", "kw:NULL"]));
  });
  it("markdown headings and inline code", () => {
    expect(kinds("md", "## Title")).toEqual(["kw:## Title"]);
    expect(kinds("md", "use `a` here")).toEqual(["str:`a`"]);
  });
  it("shell variables", () => {
    expect(kinds("sh", 'echo "$HOME" $PATH')).toEqual(['str:"$HOME"', "field:$PATH"]);
  });
  it("skips minified lines", () => {
    expect(tokenize("ts", "a".repeat(3000))).toEqual([]);
  });
  it("tokens are ordered and never overlap", () => {
    const lines = ['const x = foo.bar("a", 1) /* c */ + `t`;', "#[derive(Debug)]", "fn main() { println!(\"{}\", 1.5e3); }"];
    for (const l of lines) {
      for (const lang of ["rust", "ts"] as const) {
        let prev = 0;
        for (const t of tokenize(lang, l)) {
          expect(t.start).toBeGreaterThanOrEqual(prev);
          expect(t.end).toBeGreaterThan(t.start);
          prev = t.end;
        }
      }
    }
  });
});

describe("segmentsOf", () => {
  it("returns one plain segment without tokens or spans", () => {
    expect(segmentsOf("abc", [], [])).toEqual([{ text: "abc" }]);
    expect(segmentsOf("", [], [])).toEqual([]);
  });
  it("splits at token and word boundaries", () => {
    const tokens: Token[] = [{ start: 0, end: 3, kind: "kw" }];
    const segs = segmentsOf("let ab", tokens, [{ start: 2, end: 5 }]);
    expect(segs.map((s) => s.text).join("")).toBe("let ab");
    expect(segs).toEqual([
      { text: "le", kind: "kw", word: undefined },
      { text: "t", kind: "kw", word: true },
      { text: " a", kind: undefined, word: true },
      { text: "b", kind: undefined, word: undefined },
    ]);
  });
});

describe("tokenize: more languages", () => {
  it("dart, scala and r", () => {
    expect(kinds("dart", "@override Future<void> run(String a) async { // x")).toEqual(["kw:@override", "type:Future", "kw:void", "fn:run", "type:String", "kw:async", "com:// x"]);
    expect(kinds("scala", "override def apply(x: Int): Option[Foo] = Some(1)")).toEqual(
      expect.arrayContaining(["kw:override", "kw:def", "fn:apply", "type:Int", "type:Option", "fn:Some", "num:1"]),
    );
    expect(kinds("r", "if (x) TRUE else NULL # c")).toEqual(["kw:if", "kw:TRUE", "kw:else", "kw:NULL", "com:# c"]);
  });
  it("perl sigils, strings and POD", () => {
    expect(kinds("perl", 'my $x = shift; print "hi"; # c')).toEqual(["kw:my", "field:$x", "kw:print", 'str:"hi"', "com:# c"]);
    expect(kinds("perl", "=head1 NAME")).toEqual(["com:=head1 NAME"]);
    expect(kinds("perl", "$#list")).toEqual(["field:$#"]);
  });
  it("haskell, elixir and erlang", () => {
    expect(kinds("haskell", "f :: Maybe Int  -- entry")).toEqual(["type:Maybe", "type:Int", "com:-- entry"]);
    expect(kinds("haskell", "{-# LANGUAGE GADTs #-}")).toEqual(["meta:{-# LANGUAGE GADTs #-}"]);
    expect(kinds("haskell", "f x = {- a -} x")).toEqual(["com:{- a -}"]);
    expect(kinds("elixir", "def run(:ok, x), do: {:ok, x} # c")).toEqual(["kw:def", "fn:run", "field::ok", "kw:do", "field::ok", "com:# c"]);
    expect(kinds("elixir", '@moduledoc "hi"')).toEqual(["kw:@moduledoc", 'str:"hi"']);
    expect(kinds("erlang", "-module(foo).")).toEqual(["meta:-module(foo)."]);
    expect(kinds("erlang", "foo(X) -> X + 1. % c")).toEqual(["fn:foo", "num:1", "com:% c"]);
  });
  it("ocaml, f# and julia", () => {
    expect(kinds("ocaml", "let rec f x = (* c *) x + 1")).toEqual(["kw:let", "kw:rec", "com:(* c *)", "num:1"]);
    expect(kinds("fsharp", "let add (a: int) = a + 1 // c")).toEqual(["kw:let", "kw:int", "num:1", "com:// c"]);
    expect(kinds("fsharp", "[<EntryPoint>]")).toEqual(["meta:[<EntryPoint>]"]);
    expect(kinds("julia", "push!(a, 1) # c")).toEqual(["fn:push", "num:1", "com:# c"]);
    expect(kinds("julia", "x = 1 #= a =# 2")).toEqual(["num:1", "com:#= a =#", "num:2"]);
    expect(kinds("julia", "@time foo(1)")).toEqual(["kw:@time", "fn:foo", "num:1"]);
  });
  it("zig, nim and crystal", () => {
    expect(kinds("zig", 'const std = @import("std");')).toEqual(["kw:const", "kw:@import", 'str:"std"']);
    expect(kinds("nim", "proc foo(x: int): string = # c")).toEqual(["kw:proc", "fn:foo", "com:# c"]);
    expect(kinds("nim", "a #[ b ]# c")).toEqual(["com:#[ b ]#"]);
    expect(kinds("crystal", "def hello() : Symbol; :ok; end")).toEqual(["kw:def", "fn:hello", "type:Symbol", "field::ok", "kw:end"]);
  });
  it("visual basic, objective-c and fortran", () => {
    expect(kinds("vb", "Dim x As Integer = 5 ' c")).toEqual(["kw:Dim", "kw:As", "kw:Integer", "num:5", "com:' c"]);
    expect(kinds("vb", "Rem hello")).toEqual(["com:Rem hello"]);
    expect(kinds("vb", "#Region \"x\"")).toEqual(['meta:#Region "x"']);
    expect(kinds("objc", "@interface Foo : NSObject")).toEqual(["kw:@interface", "type:Foo", "type:NSObject"]);
    expect(kinds("objc", "#import <Foundation/Foundation.h>")).toEqual(["meta:#import <Foundation/Foundation.h>"]);
    expect(kinds("fortran", "PROGRAM hello ! greet")).toEqual(["kw:PROGRAM", "com:! greet"]);
  });
  it("pascal has two kinds of block comment", () => {
    expect(kinds("pascal", "begin { a } writeln('hi'); (* b *) end;")).toEqual(["kw:begin", "com:{ a }", "fn:writeln", "str:'hi'", "com:(* b *)", "kw:end"]);
  });
  it("verilog and vhdl", () => {
    expect(kinds("verilog", "assign y = a & 8'hFF; // c")).toEqual(["kw:assign", "num:8'hFF", "com:// c"]);
    expect(kinds("verilog", "`timescale 1ns/1ps")).toEqual(["meta:`timescale 1ns/1ps"]);
    expect(kinds("vhdl", "SIGNAL clk : std_logic; -- c")).toEqual(["kw:SIGNAL", "kw:std_logic", "com:-- c"]);
    expect(kinds("vhdl", "x <= 16#FF#;")).toEqual(["num:16#FF#"]);
  });
  it("solidity, protobuf, graphql and prisma", () => {
    expect(kinds("sol", "function f(uint256 a) public view {")).toEqual(["kw:function", "fn:f", "kw:uint256", "kw:public", "kw:view"]);
    expect(kinds("proto", "repeated string names = 1; // c")).toEqual(["kw:repeated", "kw:string", "num:1", "com:// c"]);
    expect(kinds("graphql", "query Foo($id: ID!) {")).toEqual(["kw:query", "fn:Foo", "field:$id"]);
    expect(kinds("graphql", "# c")).toEqual(["com:# c"]);
    expect(kinds("prisma", "id Int @id @default(autoincrement())")).toEqual(["type:Int", "kw:@id", "kw:@default", "fn:autoincrement"]);
    expect(kinds("prisma", '@@map("users")')).toEqual(["kw:@@map", 'str:"users"']);
  });
  it("nix, cmake, vim, tcl, awk, cabal, jsonnet and glsl", () => {
    expect(kinds("nix", "buildInputs = [ pkgs.git ]; # c")).toEqual(["field:buildInputs", "field:git", "com:# c"]);
    expect(kinds("nix", "let x = ${a}; in x")).toEqual(["kw:let", "field:${a}", "kw:in"]);
    expect(kinds("cmake", "target_link_libraries(app PRIVATE ${LIBS}) # c")).toEqual(["fn:target_link_libraries", "kw:PRIVATE", "field:${LIBS}", "com:# c"]);
    expect(kinds("cmake", "IF(WIN32)")).toEqual(["kw:IF"]);
    expect(kinds("cmake", "#[[ a ]] x")).toEqual(["com:#[[ a ]]"]);
    expect(kinds("vim", '" comment')).toEqual(['com:" comment']);
    expect(kinds("vim", "set number | let g:x = 'a'")).toEqual(["kw:set", "kw:let", "str:'a'"]);
    expect(kinds("tcl", 'proc foo {a} { puts "hi $a" }')).toEqual(["kw:proc", "kw:puts", 'str:"hi $a"']);
    expect(kinds("awk", "{ print $1 } # c")).toEqual(["kw:print", "field:$1", "com:# c"]);
    expect(kinds("cabal", "  build-depends: base >=4.7 && <5")).toEqual(["field:build-depends", "num:4.7", "num:5"]);
    expect(kinds("cabal", "library")).toEqual(["kw:library"]);
    expect(kinds("cabal", "-- c")).toEqual(["com:-- c"]);
    expect(kinds("jsonnet", "local x = std.map(f, [1]); // c")).toEqual(["kw:local", "fn:map", "num:1", "com:// c"]);
    expect(kinds("glsl", "uniform vec3 color; // c")).toEqual(["kw:uniform", "kw:vec3", "com:// c"]);
    expect(kinds("glsl", "#version 330 core")).toEqual(["meta:#version 330 core"]);
  });
  it("lisp family", () => {
    expect(kinds("lisp", "(defn foo [x] (+ x 1)) ; c")).toEqual(["kw:defn", "fn:foo", "fn:+", "num:1", "com:; c"]);
    expect(kinds("lisp", "(define-record-type point #t)")).toEqual(["kw:define-record-type", "fn:point", "kw:#t"]);
    expect(kinds("lisp", '(:require [a :as b] "s" \\a)')).toEqual(["field::require", "field::as", 'str:"s"', "str:\\a"]);
    expect(kinds("lisp", "#lang racket")).toEqual(["meta:#lang"]);
    expect(kinds("lisp", "a #| b |# c")).toEqual(["com:#| b |#"]);
  });
  it("assembly", () => {
    expect(kinds("asm", "start: mov eax, 0x10 ; c")).toEqual(["type:start", "kw:mov", "field:eax", "num:0x10", "com:; c"]);
    expect(kinds("asm", "\tmovq $1, %rax")).toEqual(["kw:movq", "num:$1", "field:%rax"]);
    expect(kinds("asm", "  .globl main")).toEqual(["kw:.globl"]);
    expect(kinds("asm", "  ldr r0, =msg @ c")).toEqual(["kw:ldr", "field:r0", "com:@ c"]);
    expect(kinds("asm", "  mov r0, #1")).toEqual(["kw:mov", "field:r0", "num:#1"]);
    expect(kinds("asm", "# c")).toEqual(["com:# c"]);
    expect(kinds("asm", "#include <x.h>")).toEqual(["meta:#include <x.h>"]);
  });
  it("latex and bibtex", () => {
    expect(kinds("tex", "\\begin{document} % c")).toEqual(["kw:\\begin", "type:document", "com:% c"]);
    expect(kinds("tex", "Let $x^2$ be \\textbf{big} 50\\% off")).toEqual(["str:$x^2$", "kw:\\textbf"]);
    expect(kinds("tex", "\\usepackage[utf8]{inputenc}")).toEqual(["kw:\\usepackage", "str:inputenc"]);
    expect(kinds("tex", "@article{key2020,")).toEqual(["kw:@article", "type:key2020"]);
    expect(kinds("tex", "  title = {A title},")).toEqual(["field:title"]);
  });
  it("restructuredtext, asciidoc and org", () => {
    expect(kinds("rst", ".. code-block:: python")).toEqual(["kw:code-block::"]);
    expect(kinds("rst", "======")).toEqual(["kw:======"]);
    expect(kinds("rst", ":param x: the ``x`` value")).toEqual(["field::param x:", "str:``x``"]);
    expect(kinds("rst", ".. a comment")).toEqual(["com:.. a comment"]);
    expect(kinds("adoc", "== Title")).toEqual(["kw:== Title"]);
    expect(kinds("adoc", ":toc: left")).toEqual(["field::toc:"]);
    expect(kinds("adoc", "// note")).toEqual(["com:// note"]);
    expect(kinds("adoc", "* item `code` *bold*")).toEqual(["kw:*", "str:`code`", "kw:*bold*"]);
    expect(kinds("adoc", "----")).toEqual(["meta:----"]);
    expect(kinds("org", "** TODO Write :work:")).toEqual(["kw:** ", "num:TODO", "kw: Write ", "meta::work:"]);
    expect(kinds("org", "#+TITLE: Hello")).toEqual(["meta:#+TITLE: Hello"]);
    expect(kinds("org", "# a comment")).toEqual(["com:# a comment"]);
    expect(kinds("org", "- [ ] item =code= [[http://a][b]]")).toEqual(["kw:-", "meta:[ ]", "str:=code=", "fn:[[http://a][b]]"]);
    expect(kinds("org", "  SCHEDULED: <2024-01-02 Tue>")).toEqual(["kw:SCHEDULED:", "num:<2024-01-02 Tue>"]);
  });
  it("patches", () => {
    expect(kinds("diff", "@@ -1,3 +1,4 @@ fn main")).toEqual(["type:@@ -1,3 +1,4 @@", "fn: fn main"]);
    expect(kinds("diff", "+added")).toEqual(["str:+added"]);
    expect(kinds("diff", "-removed")).toEqual(["kw:-removed"]);
    expect(kinds("diff", "--- a/x.ts")).toEqual(["meta:--- a/x.ts"]);
    expect(kinds("diff", "+++ b/x.ts")).toEqual(["meta:+++ b/x.ts"]);
    expect(kinds("diff", "diff --git a/x b/x")).toEqual(["meta:diff --git a/x b/x"]);
    expect(kinds("diff", "\\ No newline at end of file")).toEqual(["com:\\ No newline at end of file"]);
    expect(kinds("diff", " context")).toEqual([]);
  });
  it("csv and tsv", () => {
    expect(kinds("csv", 'a,"b,c",12,true,x,2024-01-02')).toEqual(['str:"b,c"', "num:12", "kw:true", "num:2024-01-02"]);
    expect(kinds("csv", 'id,name,qty')).toEqual(["field:name"]);
    expect(kinds("csv", 'x;1;y;2')).toEqual(["num:1", "num:2"]);
    expect(kinds("csv", '"a ""q"" b",3')).toEqual(['str:"a ""q"" b"', "num:3"]);
    expect(kinds("tsv", "name\t12\tfoo\tbar")).toEqual(["num:12", "field:bar"]);
  });
  it("log files", () => {
    expect(kinds("log", "2024-01-02 10:11:12,345 ERROR [main] com.x.Foo - failed id=42 in 3.5s")).toEqual(
      ["meta:2024-01-02 10:11:12,345", "kw:ERROR", "type:[main]", "field:id", "num:42", "num:3.5s"],
    );
    expect(kinds("log", "10:11:12 WARN a")).toEqual(["meta:10:11:12", "num:WARN"]);
    expect(kinds("log", "INFO started")).toEqual(["str:INFO"]);
    expect(kinds("log", "DEBUG x")).toEqual(["com:DEBUG"]);
    expect(kinds("log", "2024/01/02 10:11:12 [error] 12#0: bad")).toEqual(["meta:2024/01/02 10:11:12", "kw:[error]", "num:12", "num:0"]);
    expect(kinds("log", 'user=bob "x y" 10.0.0.1')).toEqual(["field:user", 'str:"x y"', "num:10.0.0.1"]);
    expect(kinds("log", "Caused by: java.lang.IllegalStateException: x")).toEqual(["type:java.lang.IllegalStateException"]);
    expect(kinds("log", "\tat com.x.Foo.bar(Foo.java:12)")).toEqual(["com:at com.x.Foo.bar(Foo.java:12)"]);
  });
  it("nginx, apache and caddy", () => {
    expect(kinds("conf", "    proxy_pass http://127.0.0.1:8080; # c")).toEqual(["kw:proxy_pass", "num:127.0.0.1", "num:8080", "com:# c"]);
    expect(kinds("conf", "listen 80; set $a $host;")).toEqual(["kw:listen", "num:80", "field:$a", "field:$host"]);
    expect(kinds("conf", "gzip on;")).toEqual(["kw:gzip", "kw:on"]);
    expect(kinds("conf", "<VirtualHost *:80>")).toEqual(["kw:<VirtualHost", "num:80", "kw:>"]);
    expect(kinds("conf", "example.com {")).toEqual(["type:example.com"]);
    expect(kinds("conf", "  reverse_proxy {$UPSTREAM}")).toEqual(["kw:reverse_proxy", "field:{$UPSTREAM}"]);
    expect(kinds("conf", "# c")).toEqual(["com:# c"]);
    expect(kinds("conf", 'RewriteRule ^/a "/b" [L]')).toEqual(["kw:RewriteRule", 'str:"/b"']);
  });
  it("pip requirements", () => {
    expect(kinds("pip", "flask[async]>=2.0,<3  # web")).toEqual(["field:flask", "type:[async]", "num:2.0", "num:3", "com:# web"]);
    expect(kinds("pip", "-r base.txt")).toEqual(["kw:-r", "str:base.txt"]);
    expect(kinds("pip", "requests==2.31.0 ; python_version < '3.8'")).toEqual(["field:requests", "num:2.31.0", "meta:; python_version < '3.8'"]);
    expect(kinds("pip", "git+https://github.com/a/b.git#egg=b")).toEqual(["str:git+https://github.com/a/b.git#egg=b"]);
    expect(kinds("pip", "# c")).toEqual(["com:# c"]);
  });
  it("ignore, attributes and CODEOWNERS", () => {
    expect(kinds("ignore", "!build/**/*.o")).toEqual(["kw:!", "meta:**", "meta:*"]);
    expect(kinds("ignore", "# c")).toEqual(["com:# c"]);
    expect(kinds("ignore", "*.png binary")).toEqual(["meta:*", "kw:binary"]);
    expect(kinds("ignore", "*.sh text eol=lf")).toEqual(["meta:*", "kw:text", "field:eol", "str:lf"]);
    expect(kinds("ignore", "/docs/ @org/team a@b.com # c")).toEqual(["field:@org/team", "field:a@b.com", "com:# c"]);
  });
  it("existing languages are unchanged by the shared scanner options", () => {
    expect(kinds("css", "@media (min-width: 10px) {")).toEqual(expect.arrayContaining(["kw:@media"]));
    expect(kinds("rust", "println!(\"a\"); // c")).toEqual(["fn:println", 'str:"a"', "com:// c"]);
    expect(kinds("ruby", "x = :sym")).toEqual([]);
  });
});
