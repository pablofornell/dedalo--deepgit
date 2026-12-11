import { describe, expect, it } from "vitest";
import {
  fenceExtension, inlineText, linkKind, MAX_MARKDOWN_PREVIEW_BYTES, parseMarkdown, resolveRelative, slugify, type MdBlock, type MdInline,
} from "./markdown";

const blocks = (src: string) => parseMarkdown(src).blocks;
const first = (src: string) => blocks(src)[0];
const inl = (src: string): MdInline[] => {
  const b = first(src);
  if (b.t !== "paragraph") throw new Error("not a paragraph: " + b.t);
  return b.children;
};
const txt = (text: string): MdInline => ({ t: "text", text });

describe("headings", () => {
  it("parses ATX headings with closing hashes", () => {
    const b = first("## Hello *world* ##");
    expect(b).toMatchObject({ t: "heading", level: 2, slug: "hello-world" });
    expect((b as Extract<MdBlock, { t: "heading" }>).children).toEqual([txt("Hello "), { t: "em", children: [txt("world")] }]);
  });
  it("needs a space after the hashes and allows at most six", () => {
    expect(first("#hashtag").t).toBe("paragraph");
    expect(first("####### seven").t).toBe("paragraph");
    expect(first("###### six")).toMatchObject({ t: "heading", level: 6 });
    expect(first("#")).toMatchObject({ t: "heading", level: 1, children: [] });
  });
  it("parses setext headings", () => {
    expect(first("Title\n=====")).toMatchObject({ t: "heading", level: 1, slug: "title" });
    expect(first("Sub title\n---")).toMatchObject({ t: "heading", level: 2, slug: "sub-title" });
  });
  it("gives unique GitHub-style slugs", () => {
    const hs = blocks("# Usage\n\n## Usage\n\n## C# & Rust: fast!\n\n## Usage") as Array<Extract<MdBlock, { t: "heading" }>>;
    expect(hs.map((h) => h.slug)).toEqual(["usage", "usage-1", "c--rust-fast", "usage-2"]);
    expect(slugify("Hello, World_1 - ok")).toBe("hello-world_1---ok");
  });
});

describe("paragraphs and inline", () => {
  it("joins lines of a paragraph with a soft break and splits on blank lines", () => {
    const b = blocks("one\ntwo\n\nthree");
    expect(b).toHaveLength(2);
    expect(inl("one\ntwo")).toEqual([txt("one\ntwo")]);
  });
  it("makes hard line breaks from two spaces or a backslash", () => {
    expect(inl("a  \nb")).toEqual([txt("a"), { t: "br" }, txt("b")]);
    expect(inl("a\\\nb")).toEqual([txt("a"), { t: "br" }, txt("b")]);
  });
  it("parses emphasis, strong and strikethrough", () => {
    expect(inl("*a* **b** ***c*** ~~d~~")).toEqual([
      { t: "em", children: [txt("a")] }, txt(" "),
      { t: "strong", children: [txt("b")] }, txt(" "),
      { t: "em", children: [{ t: "strong", children: [txt("c")] }] }, txt(" "),
      { t: "del", children: [txt("d")] },
    ]);
  });
  it("does not emphasise inside words with underscores", () => {
    expect(inl("snake_case_name and _it_")).toEqual([txt("snake_case_name and "), { t: "em", children: [txt("it")] }]);
    expect(inl("2 * 3 * 4")).toEqual([txt("2 * 3 * 4")]);
  });
  it("nests emphasis in strong", () => {
    expect(inl("**a *b* c**")).toEqual([{ t: "strong", children: [txt("a "), { t: "em", children: [txt("b")] }, txt(" c")] }]);
  });
  it("parses inline code, with backtick runs and without markdown inside", () => {
    expect(inl("`a *b*` and ``x ` y``")).toEqual([{ t: "code", text: "a *b*" }, txt(" and "), { t: "code", text: "x ` y" }]);
    expect(inl("`unclosed")).toEqual([txt("`unclosed")]);
  });
  it("handles backslash escapes", () => {
    expect(inl("\\*not em\\* \\# \\\\ \\a")).toEqual([txt("*not em* # \\ \\a")]);
  });
  it("decodes entities and keeps unknown ones", () => {
    expect(inl("&amp; &lt;b&gt; &#65; &#x42; &nope; &")).toEqual([txt("& <b> A B &nope; &")]);
  });
});

describe("links and images", () => {
  it("parses inline links with titles and formatted text", () => {
    expect(inl('[**a** b](https://x.dev/p?q=1 "T")')).toEqual([
      { t: "link", href: "https://x.dev/p?q=1", title: "T", children: [{ t: "strong", children: [txt("a")] }, txt(" b")] },
    ]);
  });
  it("allows balanced parentheses and angle brackets in the target", () => {
    expect(inl("[a](https://x/a_(b))")).toMatchObject([{ t: "link", href: "https://x/a_(b)" }]);
    expect(inl("[a](<my file.md>)")).toMatchObject([{ t: "link", href: "my file.md" }]);
  });
  it("resolves reference links, also with the definition after the use", () => {
    const b = blocks("[full][Ref] [short] [x][]\n\n[ref]: https://a.dev \"A\"\n[short]: ./b.md\n[x]: <c d>");
    expect(b).toHaveLength(1);
    expect((b[0] as { children: MdInline[] }).children.filter((n) => n.t === "link")).toMatchObject([
      { href: "https://a.dev", title: "A" }, { href: "./b.md" }, { href: "c d" },
    ]);
  });
  it("leaves unresolved brackets as text", () => {
    expect(inl("[nope] and [a][b]")).toEqual([txt("[nope] and [a][b]")]);
  });
  it("parses autolinks and bare URLs, trimming trailing punctuation", () => {
    expect(inl("<https://a.dev/x> <me@a.dev>")).toMatchObject([
      { t: "link", href: "https://a.dev/x" }, txt(" "), { t: "link", href: "mailto:me@a.dev" },
    ]);
    expect(inl("see https://a.dev/x, or www.b.dev/y).")).toMatchObject([
      txt("see "), { t: "link", href: "https://a.dev/x" }, txt(", or "), { t: "link", href: "https://www.b.dev/y" }, txt(")."),
    ]);
  });
  it("does not nest links", () => {
    expect(inl("[https://a.dev](https://a.dev)")).toEqual([
      { t: "link", href: "https://a.dev", title: "", children: [txt("https://a.dev")] },
    ]);
  });
  it("parses images and an image inside a link (a badge)", () => {
    expect(inl("![logo *x*](img/a.png \"t\")")).toEqual([{ t: "image", src: "img/a.png", alt: "logo x", title: "t" }]);
    expect(inl("[![build](https://img.shields.io/b.svg)](https://ci.dev)")).toMatchObject([
      { t: "link", href: "https://ci.dev", children: [{ t: "image", src: "https://img.shields.io/b.svg", alt: "build" }] },
    ]);
  });
  it("classifies link targets and refuses dangerous schemes", () => {
    expect(linkKind("https://a.dev")).toBe("external");
    expect(linkKind("HTTP://a.dev")).toBe("external");
    expect(linkKind("mailto:a@b.c")).toBe("external");
    expect(linkKind("#usage")).toBe("anchor");
    expect(linkKind("docs/a.md#x")).toBe("relative");
    expect(linkKind("../a.md")).toBe("relative");
    expect(linkKind("javascript:alert(1)")).toBe("unsafe");
    expect(linkKind(" java\nscript:alert(1)")).toBe("unsafe");
    expect(linkKind("data:text/html;base64,AAAA")).toBe("unsafe");
    expect(linkKind("file:///etc/passwd")).toBe("unsafe");
    expect(linkKind("//evil.example/x")).toBe("unsafe");
  });
  it("resolves relative paths against the document", () => {
    expect(resolveRelative("README.md", "img/a.png")).toBe("img/a.png");
    expect(resolveRelative("docs/guide/a.md", "../img/a%20b.png?raw=true")).toBe("docs/img/a b.png");
    expect(resolveRelative("docs/a.md", "./b.md#top")).toBe("docs/b.md");
    expect(resolveRelative("docs/a.md", "/root.md")).toBe("root.md");
    expect(resolveRelative("a.md", "../../x.png")).toBe("x.png");
  });
});

describe("raw HTML", () => {
  it("never produces markup: unknown tags and scripts stay as text", () => {
    const b = inl("a <script>alert(1)</script> b <Foo bar='x'>");
    expect(inlineText(b)).toBe("a <script>alert(1)</script> b <Foo bar='x'>");
    expect(b.every((n) => n.t === "text")).toBe(true);
  });
  it("drops harmless tags and keeps their text", () => {
    expect(inl("<p align=\"center\">Hi<br>there</p>")).toEqual([txt("Hi"), { t: "br" }, txt("there")]);
    expect(inl("<details><summary>More</summary>body</details>")).toEqual([txt("Morebody")]);
  });
  it("turns <img> into an image and <a href> into a link, with attributes read safely", () => {
    expect(inl('<img src="a.png" alt="A &amp; B" width="10">')).toEqual([{ t: "image", src: "a.png", alt: "A & B", title: "" }]);
    expect(inl("<a href='https://a.dev'><img src=\"b.png\"></a>")).toEqual([
      { t: "link", href: "https://a.dev", title: "", children: [{ t: "image", src: "b.png", alt: "", title: "" }] },
    ]);
    // the dangerous target is kept in the tree; the view refuses it because of linkKind
    expect(linkKind((inl('<a href="javascript:alert(1)">x</a>')[0] as { href: string }).href)).toBe("unsafe");
  });
  it("drops HTML comments, also multi-line ones", () => {
    expect(blocks("a\n\n<!-- hidden\nstill hidden -->\n\nb")).toHaveLength(2);
    expect(inl("x <!-- c --> y")).toEqual([txt("x  y")]);
  });
  it("shows an event handler or style attribute as text, not as markup", () => {
    const b = inl('<div onclick="x()">t</div> <img src=x onerror="alert(1)">');
    expect(b.some((n) => n.t === "image")).toBe(true);
    expect(JSON.stringify(b)).not.toContain("onerror");
  });
});

describe("code blocks", () => {
  it("parses fenced code with the language and keeps the body verbatim", () => {
    expect(first("```ts title=x\nconst a = 1;\n\n  # not a heading\n```")).toEqual({
      t: "code", lang: "ts", text: "const a = 1;\n\n  # not a heading",
    });
    expect(first("~~~\nplain\n~~~")).toEqual({ t: "code", lang: "", text: "plain" });
  });
  it("closes only with a fence at least as long, and runs to the end when unterminated", () => {
    expect(first("````md\n```\ninner\n```\n````")).toEqual({ t: "code", lang: "md", text: "```\ninner\n```" });
    expect(blocks("```\nopen\nforever")).toEqual([{ t: "code", lang: "", text: "open\nforever" }]);
  });
  it("parses indented code and does not let it interrupt a paragraph", () => {
    expect(first("    a\n\n      b\n")).toEqual({ t: "code", lang: "", text: "a\n\n  b" });
    expect(blocks("para\n    still para")).toHaveLength(1);
  });
  it("maps fence languages to extensions", () => {
    expect(fenceExtension("TypeScript")).toBe("ts");
    expect(fenceExtension("c++")).toBe("cpp");
    expect(fenceExtension("rs")).toBe("rs");
    expect(fenceExtension("")).toBeNull();
    expect(fenceExtension("text")).toBeNull();
  });
});

describe("block quotes", () => {
  it("parses nested quotes and lazy continuation", () => {
    expect(first("> a\n> > b\ncontinued")).toEqual({
      t: "quote",
      children: [{ t: "paragraph", children: [txt("a")] }, { t: "quote", children: [{ t: "paragraph", children: [txt("b\ncontinued")] }] }],
    });
  });
  it("holds other blocks", () => {
    const q = first("> # T\n>\n> - x\n> - y\n>\n> ```\n> code\n> ```") as Extract<MdBlock, { t: "quote" }>;
    expect(q.children.map((c) => c.t)).toEqual(["heading", "list", "code"]);
  });
  it("ends at a blank line", () => {
    expect(blocks("> a\n\nb").map((b) => b.t)).toEqual(["quote", "paragraph"]);
  });
});

describe("lists", () => {
  it("parses a tight bullet list", () => {
    const l = first("- a\n- b\n- c") as Extract<MdBlock, { t: "list" }>;
    expect(l).toMatchObject({ ordered: false, tight: true });
    expect(l.items.map((i) => inlineText((i.children[0] as { children: MdInline[] }).children))).toEqual(["a", "b", "c"]);
  });
  it("is loose when items are separated by blank lines", () => {
    expect(first("- a\n\n- b")).toMatchObject({ t: "list", tight: false });
    expect(first("- a\n\n  more\n- b")).toMatchObject({ t: "list", tight: false });
  });
  it("parses ordered lists with a start number and both delimiters", () => {
    expect(first("3. a\n4. b")).toMatchObject({ t: "list", ordered: true, start: 3 });
    expect(first("1) a\n2) b")).toMatchObject({ t: "list", ordered: true, start: 1 });
  });
  it("starts a new list when the bullet changes", () => {
    expect(blocks("- a\n- b\n* c").map((b) => b.t)).toEqual(["list", "list"]);
  });
  it("nests lists by indentation", () => {
    const l = first("- a\n  - b\n    - c\n- d\n\n1. x\n   1. y") as Extract<MdBlock, { t: "list" }>;
    expect(l.items).toHaveLength(2);
    const inner = l.items[0].children[1] as Extract<MdBlock, { t: "list" }>;
    expect(inner.t).toBe("list");
    expect((inner.items[0].children[1] as Extract<MdBlock, { t: "list" }>).items).toHaveLength(1);
    expect(blocks("1. x\n   1. y")[0]).toMatchObject({ t: "list", ordered: true });
  });
  it("keeps code blocks and paragraphs inside an item", () => {
    const l = first("- a\n\n  ```sh\n  npm i\n  ```\n- b") as Extract<MdBlock, { t: "list" }>;
    expect(l.items[0].children.map((c) => c.t)).toEqual(["paragraph", "code"]);
    expect(l.items[0].children[1]).toEqual({ t: "code", lang: "sh", text: "npm i" });
  });
  it("parses task list items", () => {
    const l = first("- [ ] todo\n- [x] done\n- [X] Done\n- [y] no") as Extract<MdBlock, { t: "list" }>;
    expect(l.items.map((i) => i.checked)).toEqual([false, true, true, null]);
    expect(inlineText((l.items[1].children[0] as { children: MdInline[] }).children)).toBe("done");
  });
  it("does not take `-text`, `2024.` in prose or a rule for a list", () => {
    expect(first("-text").t).toBe("paragraph");
    expect(blocks("* * *").map((b) => b.t)).toEqual(["hr"]);
    expect(blocks("text\n2. not a list start inside a paragraph").map((b) => b.t)).toEqual(["paragraph"]);
  });
  it("continues an item with a lazy line", () => {
    const l = first("- a\nlazy\n- b") as Extract<MdBlock, { t: "list" }>;
    expect(l.items).toHaveLength(2);
    expect(inlineText((l.items[0].children[0] as { children: MdInline[] }).children)).toBe("a\nlazy");
  });
});

describe("tables", () => {
  const src = "| Name | Qty | Note |\n|:-----|----:|:----:|\n| a | 1 | x \\| y |\n| b | 2 |\n";
  it("parses header, alignment and rows (short rows are padded)", () => {
    const t = first(src) as Extract<MdBlock, { t: "table" }>;
    expect(t.align).toEqual(["left", "right", "center"]);
    expect(t.head.map(inlineText)).toEqual(["Name", "Qty", "Note"]);
    expect(t.rows.map((r) => r.map(inlineText))).toEqual([["a", "1", "x | y"], ["b", "2", ""]]);
  });
  it("works without outer pipes and parses inline content in cells", () => {
    const t = first("a | b\n--- | ---\n`c` | **d**") as Extract<MdBlock, { t: "table" }>;
    expect(t.align).toEqual([null, null]);
    expect(t.rows[0][0]).toEqual([{ t: "code", text: "c" }]);
    expect(t.rows[0][1]).toEqual([{ t: "strong", children: [txt("d")] }]);
  });
  it("is not a table when the delimiter row does not match the header", () => {
    expect(first("a | b\n--- | --- | ---\nc | d").t).toBe("paragraph");
    expect(first("a | b").t).toBe("paragraph");
  });
  it("ends at a blank line", () => {
    expect(blocks("a|b\n-|-\n1|2\n\nafter").map((b) => b.t)).toEqual(["table", "paragraph"]);
  });
});

describe("rules and mixed documents", () => {
  it("parses horizontal rules", () => {
    expect(blocks("---\n***\n___\n- - -").map((b) => b.t)).toEqual(["hr", "hr", "hr", "hr"]);
  });
  it("handles CRLF, tabs and a BOM", () => {
    expect(blocks("﻿# a\r\n\r\n-\tx\r\n").map((b) => b.t)).toEqual(["heading", "list"]);
    expect(first("\tcode")).toEqual({ t: "code", lang: "", text: "code" });
  });
  it("parses a small README", () => {
    const readme = [
      "# Project", "", "[![CI](https://img.shields.io/ci.svg)](https://ci.dev)", "", "## Install", "",
      "```sh", "npm i project", "```", "", "| a | b |", "|---|---|", "| 1 | 2 |", "", "> **Note**", "> Be careful.", "",
    ].join("\n");
    expect(blocks(readme).map((b) => b.t)).toEqual(["heading", "paragraph", "heading", "code", "table", "quote"]);
  });
  it("copes with hostile and degenerate input without throwing", () => {
    const nasty = [
      "*".repeat(5000), "[".repeat(3000), "`".repeat(3000), ">".repeat(200) + " x", "- ".repeat(100) + "x", "<".repeat(3000), "|".repeat(2000),
      "![a](" + "(".repeat(500), "\0‮",
    ];
    for (const s of nasty) expect(() => parseMarkdown(s)).not.toThrow();
    expect(parseMarkdown("").blocks).toEqual([]);
  });
  it("parses a 5000-line document quickly", () => {
    const line = "Some **bold** text with a [link](https://a.dev) and `code`, plus _emphasis_.\n";
    const doc = Array.from({ length: 1000 }, (_, i) => `## Section ${i}\n\n${line}${line}\n- item ${i}\n- item\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`).join("\n");
    const t0 = performance.now();
    const out = parseMarkdown(doc);
    expect(out.blocks.length).toBeGreaterThan(3000);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe("performance on hostile input", () => {
  /** Generous for CI: each of these took 20 to 400 ms when measured, the quadratic versions took seconds to minutes. */
  const LIMIT_MS = 1500;
  const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
  const cases: Array<[string, () => string]> = [
    ["one 8000-line paragraph", () => lines(8000, (i) => `line ${i} of a long paragraph, nothing special`)],
    ["200000 lines of `a`", () => "a\n".repeat(200000)],
    ["100000 hard line breaks", () => "a  \n".repeat(100000)],
    ["an 8000-line block quote", () => lines(8000, (i) => `> line ${i} of a long quote, nothing special`)],
    ["20000 unclosed link targets", () => "[a](".repeat(20000)],
    ["20000 unclosed link titles", () => "[a](b (".repeat(20000)],
    ["20000 unclosed <...> targets", () => "[a](<".repeat(20000)],
    ["40000 opening emphasis markers", () => "*a ".repeat(40000)],
    ["40000 closing emphasis markers", () => "a* ".repeat(40000)],
    ["40000 emphasis pairs", () => "*a* ".repeat(40000)],
    ["mixed emphasis and strong", () => "*a **b* c** ".repeat(15000)],
    ["unclosed strikethrough", () => "~~a ".repeat(30000)],
    ["mixed * and _", () => "*a _b* c_ ".repeat(15000)],
    ["bare URLs inside link text", () => "[http://".repeat(20000)],
    ["a URL with 80000 closing parentheses", () => "https://a.b/" + ")".repeat(80000)],
    ["a URL with 80000 trailing punctuation marks", () => "https://a.b/" + "!".repeat(80000) + "x"],
    ["unmatched brackets", () => "[".repeat(40000) + "]".repeat(40000)],
    ["unmatched brackets with a reference defined", () => "[x]: /u\n\n" + "[".repeat(40000) + "]".repeat(40000)],
    ["30000 links", () => "[a](b) ".repeat(30000)],
    ["open images followed by links", () => "![x ".repeat(15000) + "[a](b) ".repeat(15000)],
    ["unclosed HTML comments, block and inline", () => "<!--".repeat(20000) + "\n\n" + "a <!--".repeat(20000)],
    ["unclosed tags", () => "<a ".repeat(30000) + '<a "'.repeat(20000)],
    ["20000 unclosed <a> anchors", () => "<a href=x>".repeat(20000)],
    ["a line of 80000 quote markers, then a lazy line", () => ">".repeat(80000) + "\nfoo"],
    ["deeply nested emphasis", () => "*a ".repeat(30000) + "a* ".repeat(30000)],
    ["table with 30000 rows", () => "a|b\n-|-\n" + "1|2\n".repeat(30000)],
    ["a list of 50000 items", () => "- a\n".repeat(50000)],
  ];
  for (const [name, make] of cases) {
    it(`parses ${name} in under ${LIMIT_MS} ms`, () => {
      const src = make();
      const t0 = performance.now();
      parseMarkdown(src);
      expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
    });
  }

  it("keeps the meaning of the paths that were optimised", () => {
    // hard breaks are still found from the spaces before the line break
    expect(inl("a  \n  b")).toEqual([txt("a"), { t: "br" }, txt("b")]);
    expect(inl("a \nb")).toEqual([txt("a\nb")]);
    expect(inl("*a*  \nb")).toEqual([{ t: "em", children: [txt("a")] }, { t: "br" }, txt("b")]);
    // emphasis after an unmatched closer, and the rule of 3
    expect(inl("a* *b*")).toEqual([txt("a* "), { t: "em", children: [txt("b")] }]);
    expect(inl("*foo**bar**baz*")).toEqual([{ t: "em", children: [txt("foo"), { t: "strong", children: [txt("bar")] }, txt("baz")] }]);
    // a link inside link text is not made, before or after it
    expect(inl("[a [b](c) d](e)")).toMatchObject([txt("[a "), { t: "link", href: "c" }, txt(" d](e)")]);
    expect(inl("[a](b) [c](d)")).toMatchObject([{ t: "link", href: "b" }, txt(" "), { t: "link", href: "d" }]);
    expect(inl("![a [b](c)](d)")).toMatchObject([{ t: "image", src: "d" }]);
    // the link target limits
    expect(inl("[a](b(c(d)))")).toMatchObject([{ t: "link", href: "b(c(d))" }]);
    expect(inl("[a](" + "(".repeat(40) + ")" + ")".repeat(40) + ")")[0]).toEqual(txt("[a](" + "(".repeat(40) + ")" + ")".repeat(40) + ")"));
    expect(inl('[a](b "title (x)")')).toMatchObject([{ t: "link", href: "b", title: "title (x)" }]);
    expect(inl("[a](<b c>)")).toMatchObject([{ t: "link", href: "b c" }]);
    expect(inl("x <!-- 1 --> y <!-- 2 --> z")).toEqual([txt("x  y  z")]);
    expect(inl("x <!-- open")).toEqual([txt("x <!-- open")]);
  });

  it("does not overflow the stack on a huge number of nodes or levels", () => {
    expect(() => parseMarkdown("[a](b) ".repeat(300000))).not.toThrow();
    expect(() => parseMarkdown("*a ".repeat(20000) + "a* ".repeat(20000))).not.toThrow();
    // emphasis nesting is capped, so the recursive view cannot run out of stack
    const depth = (nodes: MdInline[]): number =>
      Math.max(0, ...nodes.map((n) => (n.t === "em" || n.t === "strong" || n.t === "del" || n.t === "link" ? 1 + depth(n.children) : 0)));
    expect(depth(inl("*a ".repeat(500) + "a* ".repeat(500)))).toBeLessThanOrEqual(70);
  });

  it("exports the size above which the preview should not be used", () => {
    expect(MAX_MARKDOWN_PREVIEW_BYTES).toBe(512 * 1024);
  });
});
