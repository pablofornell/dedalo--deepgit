// @vitest-environment node
import { describe, expect, it } from "vitest";
import { editorLanguageFor, languageFor, tokenize, type Lang } from "./syntax";

const kinds = (lang: Lang, text: string) => tokenize(lang, text).map((t) => `${t.kind}:${text.slice(t.start, t.end)}`);

describe("languageFor by file name", () => {
  it("maps config files", () => {
    expect(languageFor("src/main/resources/application.properties")).toBe("properties");
    expect(languageFor("application-dev.properties")).toBe("properties");
    expect(languageFor("php.ini")).toBe("ini");
    expect(languageFor(".editorconfig")).toBe("ini");
    expect(languageFor(".env")).toBe("env");
    expect(languageFor("deploy/.env.production")).toBe("env");
    expect(languageFor("prod.env")).toBe("env");
  });
  it("maps build files by name", () => {
    expect(languageFor("Dockerfile")).toBe("docker");
    expect(languageFor("docker/Dockerfile.dev")).toBe("docker");
    expect(languageFor("app.dockerfile")).toBe("docker");
    expect(languageFor("Makefile")).toBe("make");
    expect(languageFor("rules.mk")).toBe("make");
    expect(languageFor("app/build.gradle")).toBe("groovy");
    expect(languageFor("Jenkinsfile")).toBe("groovy");
    expect(languageFor("build.gradle.kts")).toBe("kt");
    expect(languageFor("Gemfile")).toBe("ruby");
    expect(languageFor(".bashrc")).toBe("sh");
  });
  it("maps the common languages", () => {
    const cases: [string, Lang][] = [
      ["a.xml", "xml"], ["pom.xml", "xml"], ["logo.svg", "xml"], ["index.html", "html"], ["App.vue", "html"], ["a.css", "css"], ["a.scss", "scss"],
      ["a.js", "ts"], ["a.ts", "ts"], ["a.rs", "rust"], ["a.py", "py"], ["A.java", "java"], ["A.kt", "kt"], ["a.go", "go"], ["a.c", "c"],
      ["a.h", "c"], ["a.cpp", "cpp"], ["A.cs", "cs"], ["a.sql", "sql"], ["a.sh", "sh"], ["a.md", "md"], ["a.yaml", "yaml"], ["a.json", "json"],
      ["a.toml", "toml"], ["a.php", "php"], ["a.rb", "ruby"], ["a.swift", "swift"], ["a.lua", "lua"], ["a.ps1", "ps"], ["a.bat", "bat"], ["main.tf", "hcl"],
    ];
    for (const [path, lang] of cases) expect(languageFor(path), path).toBe(lang);
  });
  it("editorLanguageFor falls back to the generic scanner", () => {
    expect(editorLanguageFor("notes.txt")).toBe("text");
    expect(editorLanguageFor(".gitignore")).toBe("text");
    expect(editorLanguageFor("LICENSE")).toBe("text");
    expect(editorLanguageFor("application.properties")).toBe("properties");
  });
});

describe("tokenize: properties, ini, env", () => {
  it("colours an application.properties line", () => {
    expect(kinds("properties", "server.port=8080")).toEqual(["field:server.port", "num:8080"]);
    expect(kinds("properties", "spring.datasource.url=jdbc:mysql://localhost/db")).toEqual(["field:spring.datasource.url", "str:jdbc:mysql://localhost/db"]);
    expect(kinds("properties", "debug = true")).toEqual(["field:debug", "kw:true"]);
    expect(kinds("properties", "app.name: My App")).toEqual(["field:app.name", "str:My App"]);
  });
  it("colours comments and placeholders", () => {
    expect(kinds("properties", "# comment")).toEqual(["com:# comment"]);
    expect(kinds("properties", "! comment")).toEqual(["com:! comment"]);
    expect(kinds("properties", "url=http://${host:localhost}:80/x#frag")).toEqual(["field:url", "str:http://", "meta:${host:localhost}", "str::80/x#frag"]);
  });
  it("a properties line with only a key is a field", () => {
    expect(kinds("properties", "empty.key")).toEqual(["field:empty.key"]);
  });
  it("ini sections, keys and inline comments", () => {
    expect(kinds("ini", "[core]")).toEqual(["type:[core]"]);
    expect(kinds("ini", "; note")).toEqual(["com:; note"]);
    expect(kinds("ini", "name = value ; trailing")).toEqual(["field:name", "str:value", "com:; trailing"]);
    expect(kinds("ini", 'path = "a ; b"')).toEqual(["field:path", 'str:"a ; b"']);
  });
  it("env files", () => {
    expect(kinds("env", "export PORT=3000")).toEqual(["kw:export", "field:PORT", "num:3000"]);
    expect(kinds("env", 'DB_URL="postgres://u:p@h/db" # prod')).toEqual(["field:DB_URL", 'str:"postgres://u:p@h/db"', "com:# prod"]);
    expect(kinds("env", "EMPTY=")).toEqual(["field:EMPTY"]);
  });
});

describe("tokenize: markup", () => {
  it("colours tags, attributes and values", () => {
    expect(kinds("xml", '<dependency scope="test">')).toEqual(["kw:<dependency", "field:scope", 'str:"test"', "kw:>"]);
    expect(kinds("xml", "<version>1.2</version>")).toEqual(["kw:<version", "kw:>", "kw:</version", "kw:>"]);
    expect(kinds("xml", "<br/>")).toEqual(["kw:<br", "kw:/>"]);
  });
  it("comments, declarations and entities", () => {
    expect(kinds("xml", "<!-- a -->")).toEqual(["com:<!-- a -->"]);
    expect(kinds("xml", '<?xml version="1.0"?>')).toEqual(['meta:<?xml version="1.0"?>']);
    expect(kinds("html", "<!DOCTYPE html>")).toEqual(["meta:<!DOCTYPE html>"]);
    expect(kinds("xml", "a &amp; b")).toEqual(["num:&amp;"]);
  });
  it("a line that continues a tag still colours its attributes", () => {
    expect(kinds("html", '    class="x" id=main>')).toEqual(["field:class", 'str:"x"', "field:id", "str:main", "kw:>"]);
  });
  it("text between tags stays plain", () => {
    expect(kinds("html", "<p>a > b</p>")).toEqual(["kw:<p", "kw:>", "kw:</p", "kw:>"]);
  });
});

describe("tokenize: the other languages", () => {
  it("c and c++", () => {
    expect(kinds("c", "#include <stdio.h>")).toEqual(["meta:#include <stdio.h>"]);
    expect(kinds("c", "int main(void) { return 0; }")).toEqual(expect.arrayContaining(["kw:int", "fn:main", "kw:void", "kw:return", "num:0"]));
    expect(kinds("cpp", "p->next = nullptr; // end")).toEqual(["field:next", "kw:nullptr", "com:// end"]);
  });
  it("c#", () => {
    expect(kinds("cs", "[Fact]")).toEqual(["meta:[Fact]"]);
    expect(kinds("cs", "public async Task Run() {}")).toEqual(expect.arrayContaining(["kw:public", "kw:async", "type:Task", "fn:Run"]));
  });
  it("dockerfile instructions", () => {
    expect(kinds("docker", "FROM node:20 AS build")).toEqual(["kw:FROM", "num:20", "kw:AS"]);
    expect(kinds("docker", "RUN apt-get update && echo $HOME")).toEqual(["kw:RUN", "field:$HOME"]);
    expect(kinds("docker", "# comment")).toEqual(["com:# comment"]);
    expect(kinds("docker", "  env A=b")).toEqual(["kw:env"]);
  });
  it("makefile targets, variables and references", () => {
    expect(kinds("make", "build: deps")).toEqual(["type:build"]);
    expect(kinds("make", "CC := gcc")).toEqual(["field:CC"]);
    expect(kinds("make", "\t$(CC) -o $@ $<")).toEqual(["field:$(CC)", "field:$@", "field:$<"]);
    expect(kinds("make", ".PHONY: all")).toEqual(["type:.PHONY"]);
    expect(kinds("make", "# note")).toEqual(["com:# note"]);
  });
  it("gradle and groovy", () => {
    expect(kinds("groovy", "implementation 'org.x:y:1.0'")).toEqual(["kw:implementation", "str:'org.x:y:1.0'"]);
    expect(kinds("groovy", "// c")).toEqual(["com:// c"]);
  });
  it("hcl keys", () => {
    expect(kinds("hcl", 'resource "aws_s3_bucket" "b" {')).toEqual(["kw:resource", 'str:"aws_s3_bucket"', 'str:"b"']);
    expect(kinds("hcl", "  count = 2")).toEqual(["field:count", "num:2"]);
  });
  it("lua block and line comments", () => {
    expect(kinds("lua", "-- hi")).toEqual(["com:-- hi"]);
    expect(kinds("lua", "x --[[ y ]] z")).toEqual(["com:--[[ y ]]"]);
  });
  it("powershell, batch, php, ruby, swift", () => {
    expect(kinds("ps", "$x = Get-Item # c")).toEqual(["field:$x", "com:# c"]);
    expect(kinds("bat", "REM hi")).toEqual(["com:REM hi"]);
    expect(kinds("bat", "echo %PATH%")).toEqual(["kw:echo", "field:%PATH%"]);
    expect(kinds("bat", ":done")).toEqual(["type::done"]);
    expect(kinds("php", "$a->b = 1; // x")).toEqual(["field:$a", "field:b", "num:1", "com:// x"]);
    expect(kinds("ruby", "def hello # x")).toEqual(["kw:def", "com:# x"]);
    expect(kinds("swift", "func a() -> Int {")).toEqual(expect.arrayContaining(["kw:func", "fn:a", "type:Int"]));
  });
  it("css at-rules and scss line comments", () => {
    expect(kinds("css", "@media (min-width: 10px) {")).toEqual(expect.arrayContaining(["kw:@media", "num:10px"]));
    expect(kinds("scss", "// c")).toEqual(["com:// c"]);
    expect(kinds("scss", "$gap: 4px;")).toEqual(["field:$gap", "num:4px"]);
  });
  it("jsonc comments", () => {
    expect(kinds("json", '  "a": 1, // c')).toEqual(['field:"a"', "num:1", "com:// c"]);
  });
  it("a # inside a word is not a comment", () => {
    expect(kinds("sh", "curl http://a/b#c")).toEqual([]);
    expect(kinds("yaml", "url: http://a/b#c")).toEqual(["field:url"]);
  });
  it("# is a comment right after code in TOML, Python and Ruby", () => {
    expect(kinds("toml", 'a = "b"# c')).toEqual(["field:a", 'str:"b"', "com:# c"]);
    expect(kinds("py", "foo(1)# don't")).toEqual(["fn:foo", "num:1", "com:# don't"]);
    expect(kinds("ruby", "x = 1# c")).toEqual(["num:1", "com:# c"]);
  });
  it("markdown links, bold and quotes", () => {
    expect(kinds("md", "see [docs](http://a.b) now")).toEqual(["fn:[docs]", "str:(http://a.b)"]);
    expect(kinds("md", "a **bold** b")).toEqual(["kw:**bold**"]);
    expect(kinds("md", "> quoted")).toEqual(["com:> quoted"]);
  });
});

describe("tokenize: the generic text fallback", () => {
  it("colours comments with #, // and ;", () => {
    expect(kinds("text", "# a")).toEqual(["com:# a"]);
    expect(kinds("text", "  // a")).toEqual(["com:// a"]);
    expect(kinds("text", "; a")).toEqual(["com:; a"]);
    expect(kinds("text", "x = 1 # a")).toEqual(["field:x", "num:1", "com:# a"]);
  });
  it("colours strings and numbers", () => {
    expect(kinds("text", 'name "Ann" 42 true')).toEqual(['str:"Ann"', "num:42", "kw:true"]);
  });
  it("does not treat an apostrophe or a URL as a comment or string", () => {
    expect(kinds("text", "don't stop")).toEqual([]);
    expect(kinds("text", "see http://a.b/c")).toEqual([]);
    expect(kinds("text", "'quoted' word")).toEqual(["str:'quoted'"]);
  });
  it("sections and keys", () => {
    expect(kinds("text", "[server]")).toEqual(["type:[server]"]);
    expect(kinds("text", "worker_processes=4")).toEqual(["field:worker_processes", "num:4"]);
  });
});

describe("tokenize: every language", () => {
  it("keeps tokens ordered, inside the line and apart", () => {
    const langs: Lang[] = [
      "rust", "ts", "json", "toml", "yaml", "md", "css", "scss", "sql", "py", "go", "java", "kt", "sh", "c", "cpp", "cs", "groovy", "ruby", "php", "swift",
      "lua", "ps", "bat", "docker", "make", "hcl", "properties", "ini", "env", "xml", "html", "text",
    ];
    const lines = ['a = "x" # c', "<a href='x'>1</a>", "key: value // c", "[sec]", "FROM a AS b", "\tgcc $@ $(X)", "const x = foo.bar(1, 'a') /* c */;", "- [l](u) **b** `c`", "%A% 12 0x1F", "  ", "é ñ 日本語 = 1"];
    for (const lang of langs) {
      for (const l of lines) {
        let prev = 0;
        for (const t of tokenize(lang, l)) {
          expect(t.start, `${lang}: ${l}`).toBeGreaterThanOrEqual(prev);
          expect(t.end, `${lang}: ${l}`).toBeGreaterThan(t.start);
          expect(t.end, `${lang}: ${l}`).toBeLessThanOrEqual(l.length);
          prev = t.end;
        }
      }
    }
  });
});
