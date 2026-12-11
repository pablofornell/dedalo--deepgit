/**
 * A small, safe, GitHub-flavoured Markdown parser. Pure: text in, a block / inline tree out (never an HTML string), so the
 * view builds the DOM itself and nothing in the source can inject markup.
 *
 * Supported: ATX and setext headings, paragraphs, emphasis / strong / strikethrough, inline code, fenced and indented code
 * blocks, block quotes, ordered / unordered / task lists (nested), GFM tables with alignment, horizontal rules, links
 * (inline, reference, autolinks and bare URLs), images, hard line breaks, backslash escapes and entities.
 * Raw HTML is never passed through: `<img>` becomes an image, `<a href>` a link, `<br>` a line break, a list of harmless tags
 * (`<p>`, `<div>`, `<details>`...) is dropped and everything else shows as plain text.
 *
 * It is a pragmatic subset of CommonMark, not a full implementation (no HTML blocks, no footnotes, no setext inside lists
 * edge cases): the aim is that a README reads like it does on GitHub.
 */

export type MdAlign = "left" | "center" | "right" | null;

export type MdInline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "br" }
  | { t: "em" | "strong" | "del"; children: MdInline[] }
  | { t: "link"; href: string; title: string; children: MdInline[] }
  | { t: "image"; src: string; alt: string; title: string };

export interface MdListItem {
  /** `null` for a normal item, true / false for `[x]` / `[ ]`. */
  checked: boolean | null;
  children: MdBlock[];
}

export type MdBlock =
  | { t: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: MdInline[]; slug: string }
  | { t: "paragraph"; children: MdInline[] }
  | { t: "code"; lang: string; text: string }
  | { t: "quote"; children: MdBlock[] }
  | { t: "list"; ordered: boolean; start: number; tight: boolean; items: MdListItem[] }
  | { t: "table"; align: MdAlign[]; head: MdInline[][]; rows: MdInline[][][] }
  | { t: "hr" };

export interface MdDoc {
  blocks: MdBlock[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers shared by the parser and the view

/** Plain text of inline nodes (heading slugs, image alt text). */
export function inlineText(nodes: readonly MdInline[]): string {
  let out = "";
  for (const n of nodes) {
    switch (n.t) {
      case "text":
      case "code":
        out += n.text;
        break;
      case "br":
        out += " ";
        break;
      case "image":
        out += n.alt;
        break;
      default:
        out += inlineText(n.children);
    }
  }
  return out;
}

/** GitHub-style heading slug: lower case, punctuation removed, spaces to hyphens. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

export type LinkKind = "external" | "anchor" | "relative" | "unsafe";

/** How the view treats a link target. Only http(s) and mailto leave the app; any other scheme (javascript:, data:, file:...) is unsafe. */
export function linkKind(href: string): LinkKind {
  const h = href.trim();
  if (h.startsWith("#")) return "anchor";
  if (/^(https?:\/\/|mailto:)/i.test(h)) return "external";
  // `scheme:` before any `/ ? #`; also catches `java\nscript:` style tricks because whitespace and controls are stripped first
  const compact = h.replace(/[\u0000- \u007f-\u009f]+/g, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(compact)) return "unsafe";
  if (compact.startsWith("//")) return "unsafe";
  return "relative";
}

/** Normalises the target of a relative link or image against the directory of `path` ("docs/a.md" + "../img/x.png" -> "img/x.png"). */
export function resolveRelative(path: string, target: string): string {
  let t = target.trim();
  const cut = t.search(/[?#]/);
  if (cut >= 0) t = t.slice(0, cut);
  try {
    t = decodeURIComponent(t);
  } catch {
    /* keep as written */
  }
  const parts: string[] = t.startsWith("/") ? [] : path.split("/").slice(0, -1);
  for (const seg of t.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** File extension (for `languageFor`) of a fence info word: `typescript` -> `ts`, `c++` -> `cpp`. Unknown words are returned as written. */
const FENCE_ALIAS: Record<string, string> = {
  typescript: "ts", javascript: "js", node: "js", nodejs: "js", shell: "sh", bash: "sh", zsh: "sh", console: "sh", terminal: "sh",
  shellsession: "sh", python: "py", python3: "py", rust: "rs", golang: "go", "c++": "cpp", "c#": "cs", csharp: "cs", kotlin: "kt",
  ruby: "rb", markdown: "md", powershell: "ps1", pwsh: "ps1", batch: "bat", dockerfile: "dockerfile", makefile: "make",
  terraform: "tf", jsonc: "json", json5: "json", yml: "yaml", objc: "c", "objective-c": "c", xhtml: "html", vue: "html",
};

export function fenceExtension(lang: string): string | null {
  const l = lang.trim().toLowerCase();
  if (!l || l === "text" || l === "txt" || l === "plain" || l === "plaintext") return null;
  return FENCE_ALIAS[l] ?? l;
}

// ---------------------------------------------------------------------------------------------------------------------
// Block parser

interface Ctx {
  /** Link reference definitions, key = normalised label. */
  defs: Map<string, { href: string; title: string }>;
  /** Inline content is parsed after all blocks, because a reference definition can come after its use. */
  pending: Array<[MdInline[], string]>;
  headings: Array<Extract<MdBlock, { t: "heading" }>>;
}

const MAX_NEST = 24;
/** Longest link label (`[label]`) that is looked up among the reference definitions. */
const MAX_LABEL = 999;

/**
 * Largest document the preview should be given (the Remote files dialog shows bigger files as code). The parser stays linear
 * beyond it, but the DOM of a very large rendering is what makes the window slow.
 */
export const MAX_MARKDOWN_PREVIEW_BYTES = 512 * 1024;

const RE_BLANK = /^[ \t]*$/;
const RE_FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*(.*)$/;
const RE_ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RE_HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const RE_QUOTE = /^ {0,3}> ?(.*)$/;
const RE_LIST = /^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const RE_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const RE_DELIM_CELL = /^[ \t]*:?-+:?[ \t]*$/;
const RE_DEF = /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*(<[^>]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\)))?[ \t]*$/;

const normLabel = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** Expands tabs in the leading whitespace to spaces (tab stop 4), so the rest only has to count spaces. */
function expandIndent(line: string): string {
  if (!line.includes("\t")) return line;
  const m = /^[ \t]*/.exec(line)!;
  let col = 0;
  for (const ch of m[0]) col = ch === "\t" ? col + 4 - (col % 4) : col + 1;
  return " ".repeat(col) + line.slice(m[0].length);
}

const indentOf = (line: string): number => {
  let n = 0;
  while (n < line.length && line.charCodeAt(n) === 32) n++;
  return n;
};

interface ListMarker {
  indent: number;
  ordered: boolean;
  /** Bullet character or ordered delimiter (`.` / `)`): a different one starts a new list. */
  kind: string;
  num: number;
  /** Column where the item content starts (continuation lines need at least this indent). */
  offset: number;
  rest: string;
}

function listMarker(line: string): ListMarker | null {
  const m = RE_LIST.exec(line);
  if (!m) return null;
  const indent = m[1].length;
  const marker = m[2];
  const ordered = marker.length > 1 || /\d/.test(marker);
  const text = m[4] ?? "";
  const spaces = (m[3] ?? "").replace(/\t/g, "    ").length;
  let offset: number;
  let rest = text;
  if (text === "") offset = indent + marker.length + 1;
  else if (spaces > 4) {
    offset = indent + marker.length + 1; // the rest is an indented code block
    rest = " ".repeat(spaces - 1) + text;
  } else offset = indent + marker.length + spaces;
  return {
    indent, ordered, kind: ordered ? marker.slice(-1) : marker, num: ordered ? parseInt(marker, 10) : 1, offset, rest,
  };
}

/** Whether the line starts a block that ends a paragraph (and refuses to be a lazy continuation line). */
function startsBlock(line: string): boolean {
  if (RE_HR.test(line)) return true;
  if (RE_ATX.test(line)) return true;
  const f = RE_FENCE.exec(line);
  if (f && !(f[2][0] === "`" && f[3].includes("`"))) return true;
  if (RE_QUOTE.test(line)) return true;
  const l = listMarker(line);
  if (l && l.rest.trim() !== "" && (!l.ordered || l.num === 1)) return true;
  return /^ {0,3}<!--/.test(line);
}

function isDelimRow(line: string, cols: number): boolean {
  if (!line.includes("-")) return false;
  const cells = splitRow(line);
  return cells.length === cols && cells.every((c) => RE_DELIM_CELL.test(c));
}

/** Splits a table row on unescaped pipes. `\|` becomes `|` (also inside code spans, as GitHub does). */
function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cur);
      cur = "";
    } else cur += ch;
  }
  // a trailing pipe closes the last cell; text after the last pipe is one more cell
  if (cur.trim() !== "" || !/\|\s*$/.test(line.replace(/\\\|/g, ""))) cells.push(cur);
  return cells.map((c) => c.trim());
}

function parseContainer(lines: string[], ctx: Ctx, depth: number): { blocks: MdBlock[]; gaps: boolean } {
  const blocks: MdBlock[] = [];
  let gaps = false;
  let sawBlank = false;
  const n = lines.length;
  let i = 0;

  const push = (b: MdBlock) => {
    if (blocks.length > 0 && sawBlank) gaps = true;
    sawBlank = false;
    blocks.push(b);
  };
  const inline = (raw: string): MdInline[] => {
    const arr: MdInline[] = [];
    ctx.pending.push([arr, raw]);
    return arr;
  };

  while (i < n) {
    const line = lines[i];
    if (RE_BLANK.test(line)) {
      sawBlank = true;
      i++;
      continue;
    }

    // fenced code
    const fence = RE_FENCE.exec(line);
    if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) {
      const indent = fence[1].length;
      const ch = fence[2][0];
      const len = fence[2].length;
      const info = fence[3].trim();
      const closeRe = new RegExp(`^ {0,3}\\${ch}{${len},}[ \\t]*$`);
      const body: string[] = [];
      i++;
      while (i < n && !closeRe.test(lines[i])) {
        const l = lines[i];
        body.push(l.slice(Math.min(indent, indentOf(l))));
        i++;
      }
      if (i < n) i++; // the closing fence
      push({ t: "code", lang: info.split(/\s+/)[0] ?? "", text: body.join("\n") });
      continue;
    }

    // indented code
    if (indentOf(line) >= 4) {
      const body: string[] = [];
      while (i < n && (RE_BLANK.test(lines[i]) || indentOf(lines[i]) >= 4)) {
        body.push(lines[i].slice(Math.min(4, indentOf(lines[i]))));
        i++;
      }
      while (body.length > 0 && RE_BLANK.test(body[body.length - 1])) {
        body.pop();
      }
      // blank lines swallowed at the end still count as a gap for the next block
      const trailingBlank = RE_BLANK.test(lines[i - 1] ?? "x");
      push({ t: "code", lang: "", text: body.join("\n") });
      sawBlank = trailingBlank;
      continue;
    }

    // HTML comment
    if (/^ {0,3}<!--/.test(line)) {
      while (i < n && !lines[i].includes("-->")) i++;
      i++;
      continue;
    }

    // ATX heading
    const atx = RE_ATX.exec(line);
    if (atx) {
      const content = (atx[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      const h: Extract<MdBlock, { t: "heading" }> = { t: "heading", level: atx[1].length as 1, children: inline(content), slug: "" };
      ctx.headings.push(h);
      push(h);
      i++;
      continue;
    }

    // horizontal rule
    if (RE_HR.test(line)) {
      push({ t: "hr" });
      i++;
      continue;
    }

    // block quote
    if (RE_QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < n) {
        const m = RE_QUOTE.exec(lines[i]);
        if (m) {
          inner.push(m[1]);
          i++;
          continue;
        }
        let prev = inner[inner.length - 1];
        // the text of a nested quote line (a few levels are enough to tell whether it is a paragraph)
        for (let q = RE_QUOTE.exec(prev ?? ""), k = 0; q && k < MAX_NEST; q = RE_QUOTE.exec(prev), k++) prev = q[1];
        if (!RE_BLANK.test(lines[i]) && prev !== undefined && !RE_BLANK.test(prev) && !startsBlock(prev) && !startsBlock(lines[i])) {
          inner.push(lines[i]); // lazy continuation of a paragraph
          i++;
          continue;
        }
        break;
      }
      push({ t: "quote", children: depth < MAX_NEST ? parseContainer(inner, ctx, depth + 1).blocks : [{ t: "paragraph", children: inline(inner.join("\n")) }] });
      continue;
    }

    // list
    const marker = listMarker(line);
    if (marker) {
      const [list, next] = parseList(lines, i, ctx, depth);
      push(list);
      i = next;
      continue;
    }

    // table
    if (line.includes("|") && i + 1 < n) {
      const head = splitRow(line);
      if (head.length > 0 && isDelimRow(lines[i + 1], head.length)) {
        const align = splitRow(lines[i + 1]).map((c): MdAlign => {
          const l = c.startsWith(":");
          const r = c.endsWith(":");
          return l && r ? "center" : r ? "right" : l ? "left" : null;
        });
        const rows: MdInline[][][] = [];
        i += 2;
        while (i < n && !RE_BLANK.test(lines[i]) && !startsBlock(lines[i])) {
          const cells = splitRow(lines[i]);
          rows.push(head.map((_, k) => inline(cells[k] ?? "")));
          i++;
        }
        push({ t: "table", align, head: head.map((c) => inline(c)), rows });
        continue;
      }
    }

    // paragraph (or setext heading, or reference definitions)
    const para: string[] = [line.replace(/^ +/, "")];
    let setext = 0;
    i++;
    while (i < n) {
      const l = lines[i];
      if (RE_BLANK.test(l)) break;
      const s = RE_SETEXT.exec(l);
      if (s) {
        setext = s[1][0] === "=" ? 1 : 2;
        i++;
        break;
      }
      if (startsBlock(l)) break;
      para.push(l.replace(/^ +/, ""));
      i++;
    }
    if (setext) {
      const h: Extract<MdBlock, { t: "heading" }> = { t: "heading", level: setext as 1, children: inline(para.join("\n").trim()), slug: "" };
      ctx.headings.push(h);
      push(h);
      continue;
    }
    // reference definitions at the start of the paragraph
    while (para.length > 0) {
      const d = RE_DEF.exec(para[0]);
      if (!d || d[1].startsWith("^")) break;
      const key = normLabel(d[1]);
      if (!ctx.defs.has(key)) {
        let href = d[2];
        if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);
        ctx.defs.set(key, { href: unescapeText(href), title: d[3] ? unescapeText(d[3].slice(1, -1)) : "" });
      }
      para.shift();
    }
    if (para.length > 0) push({ t: "paragraph", children: inline(para.join("\n").replace(/[ \t]+$/, "")) });
  }
  return { blocks, gaps };
}

function parseList(lines: string[], start: number, ctx: Ctx, depth: number): [MdBlock, number] {
  const n = lines.length;
  const first = listMarker(lines[start])!;
  const items: MdListItem[] = [];
  let tight = true;
  let i = start;

  while (i < n) {
    const m = listMarker(lines[i]);
    if (!m || m.ordered !== first.ordered || m.kind !== first.kind || RE_HR.test(lines[i])) break;
    const itemLines: string[] = [m.rest];
    let blanks = 0;
    i++;
    while (i < n) {
      const l = lines[i];
      if (RE_BLANK.test(l)) {
        blanks++;
        i++;
        continue;
      }
      if (indentOf(l) >= m.offset) {
        for (; blanks > 0; blanks--) itemLines.push("");
        itemLines.push(l.slice(m.offset));
        i++;
        continue;
      }
      const prev = itemLines[itemLines.length - 1];
      if (blanks === 0 && !startsBlock(l) && !listMarker(l) && !RE_BLANK.test(prev) && !RE_FENCE.test(prev)) {
        itemLines.push(l.replace(/^ +/, "")); // lazy continuation
        i++;
        continue;
      }
      break;
    }
    i -= blanks; // blank lines after the item belong to whoever comes next

    let checked: boolean | null = null;
    const task = /^\[([ xX])\](?:[ \t]+|$)(?=\S|$)/.exec(itemLines[0]);
    if (task && (itemLines[0].length > task[0].length || task[0].endsWith(" "))) {
      checked = task[1] !== " ";
      itemLines[0] = itemLines[0].slice(task[0].length);
    }
    const inner = depth < MAX_NEST ? parseContainer(itemLines, ctx, depth + 1) : { blocks: [], gaps: false };
    if (inner.gaps) tight = false;
    items.push({ checked, children: inner.blocks });

    // the next item may come after blank lines (a loose list)
    let j = i;
    while (j < n && RE_BLANK.test(lines[j])) j++;
    if (j > i && j < n) {
      const nm = listMarker(lines[j]);
      if (nm && nm.ordered === first.ordered && nm.kind === first.kind && !RE_HR.test(lines[j])) {
        tight = false;
        i = j;
      }
    }
  }
  return [{ t: "list", ordered: first.ordered, start: first.num, tight, items }, i];
}

// ---------------------------------------------------------------------------------------------------------------------
// Inline parser

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…",
  mdash: "—", ndash: "–", laquo: "«", raquo: "»", times: "×", middot: "·", bull: "•", rarr: "→",
  larr: "←", check: "✓", hearts: "♥", deg: "°", euro: "€", pound: "£", yen: "¥", cent: "¢",
};

function decodeEntity(s: string): string | null {
  const m = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/.exec(s);
  if (!m) return null;
  if (m[3]) return ENTITIES[m[3]] ?? null;
  const code = m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16);
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
  return String.fromCodePoint(code);
}

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

/** Backslash escapes and entities, for link targets and titles. */
function unescapeText(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])|(&[#A-Za-z0-9]+;)/g, (all, esc: string | undefined, ent: string | undefined) => {
    if (esc) return esc;
    return (ent && decodeEntity(ent)) || all;
  });
}

/** Tags that are dropped (their text content stays). Anything else shows as text. */
const HARMLESS_TAGS = new Set([
  "p", "div", "span", "center", "details", "summary", "section", "article", "header", "footer", "main", "nav", "aside", "figure",
  "figcaption", "picture", "source", "b", "strong", "i", "em", "u", "s", "strike", "del", "ins", "mark", "small", "big", "sub", "sup",
  "kbd", "samp", "var", "abbr", "cite", "q", "tt", "font", "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tfoot",
  "tr", "td", "th", "caption", "colgroup", "col", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "blockquote", "pre", "code", "wbr", "br",
]);

const RE_TAG = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/;
const RE_ATTR = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributes(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  RE_ATTR.lastIndex = 0;
  for (let m = RE_ATTR.exec(s); m; m = RE_ATTR.exec(s)) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = unescapeText(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

interface Delim { t: "delim"; ch: string; count: number; orig: number; canOpen: boolean; canClose: boolean }
interface Bracket {
  t: "[";
  image: boolean;
  dead: boolean;
  /** Index in the source after the `[`. */
  pos: number;
  /** Index of this marker in the item list (items before it never move). */
  idx: number;
}
interface AnchorOpen { t: "a"; href: string; title: string }
type Item = MdInline | Delim | Bracket | AnchorOpen;

const isWs = (c: string | undefined) => c === undefined || /\s/u.test(c);
const isPunct = (c: string | undefined) => c !== undefined && /[\p{P}\p{S}]/u.test(c);

/** Turns leftover delimiters and brackets into text and merges neighbouring text nodes. */
function finalize(items: Item[]): MdInline[] {
  const out: MdInline[] = [];
  const text = (s: string) => {
    if (s === "") return;
    const last = out[out.length - 1];
    if (last && last.t === "text") last.text += s;
    else out.push({ t: "text", text: s });
  };
  for (const it of items) {
    switch (it.t) {
      case "delim":
        text(it.ch.repeat(it.count));
        break;
      case "[":
        text(it.image ? "![" : "[");
        break;
      case "a":
        break;
      case "text":
        text(it.text);
        break;
      default:
        out.push(it);
    }
  }
  return out;
}

interface LNode {
  it: Item;
  prev: LNode | null;
  next: LNode | null;
  /** Position in the original list (new emphasis nodes get a fraction), only used to compare positions. */
  seq: number;
  /** The delimiter stack: the delimiter items only, so a search never walks over text. */
  dprev: LNode | null;
  dnext: LNode | null;
}

/** Emphasis nested deeper than this loses its styling (the markers are dropped): the view walks the tree recursively. */
const MAX_EMPHASIS_DEPTH = 64;

/**
 * CommonMark's "process emphasis" on linked lists, with the `openers_bottom` optimisation: a closer that finds no opener
 * records where it stopped, so the next closer of the same kind does not look at those delimiters again, and delimiters
 * that can no longer match are dropped from the delimiter stack. Every item is looked at a bounded number of times, so the
 * cost is linear in the number of items.
 */
function processEmphasis(items: Item[]): void {
  if (!items.some((it) => it.t === "delim" && it.canClose)) return;
  const root: LNode = { it: { t: "text", text: "" }, prev: null, next: null, seq: -1, dprev: null, dnext: null };
  let prevNode = root;
  let prevDelim = root;
  for (let k = 0; k < items.length; k++) {
    const node: LNode = { it: items[k], prev: prevNode, next: null, seq: k, dprev: null, dnext: null };
    prevNode.next = node;
    prevNode = node;
    if (items[k].t === "delim") {
      node.dprev = prevDelim;
      prevDelim.dnext = node;
      prevDelim = node;
    }
  }
  const unlink = (n: LNode) => {
    n.prev!.next = n.next;
    if (n.next) n.next.prev = n.prev;
  };
  const dunlink = (n: LNode) => {
    n.dprev!.dnext = n.dnext;
    if (n.dnext) n.dnext.dprev = n.dprev;
  };
  /** Per kind of closer, the `seq` of the delimiter below which no opener can be found. */
  const bottoms = new Map<string, number>();
  /**
   * Emphasis nodes made so far as (seq, depth), kept as a stack whose depths strictly decrease: the deepest node after a
   * given position is found by binary search. Nodes are made left to right, so a later node always contains or follows an
   * earlier one, and the nodes after an opener are exactly the ones its content will hold.
   */
  const made: Array<{ seq: number; depth: number }> = [];
  const depthAfter = (seq: number): number => {
    let lo = 0;
    let hi = made.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (made[mid].seq > seq) hi = mid;
      else lo = mid + 1;
    }
    return lo < made.length ? made[lo].depth : 0;
  };

  let closer: LNode | null = root.dnext;
  while (closer) {
    const cd = closer.it as Delim;
    if (!cd.canClose) {
      closer = closer.dnext;
      continue;
    }
    const key = cd.ch === "~" ? "~" + cd.count : cd.ch + (cd.canOpen ? 1 : 0) + (cd.orig % 3);
    const bottom = bottoms.get(key) ?? -1;
    let found: LNode | null = null;
    for (let op = closer.dprev; op && op.seq > bottom; op = op.dprev) {
      const o = op.it as Delim;
      if (o.ch !== cd.ch || !o.canOpen) continue;
      if (cd.ch === "~") {
        if (o.count !== cd.count) continue;
      } else if ((o.canClose || cd.canOpen) && (o.orig + cd.orig) % 3 === 0 && !(o.orig % 3 === 0 && cd.orig % 3 === 0)) continue;
      found = op;
      break;
    }
    if (!found) {
      bottoms.set(key, closer.dprev!.seq);
      const next: LNode | null = closer.dnext;
      if (!cd.canOpen) dunlink(closer);
      closer = next;
      continue;
    }
    const opener = found.it as Delim;
    const use = cd.ch === "~" ? cd.count : opener.count >= 2 && cd.count >= 2 ? 2 : 1;
    opener.count -= use;
    cd.count -= use;
    // the delimiters in between become plain text
    for (let x = found.dnext; x && x !== closer; ) {
      const next: LNode | null = x.dnext;
      dunlink(x);
      x = next;
    }
    const depth = depthAfter(found.seq) + 1;
    if (depth <= MAX_EMPHASIS_DEPTH) {
      const inner: Item[] = [];
      for (let x = found.next; x && x !== closer; x = x.next) inner.push(x.it);
      const node: LNode = {
        it: { t: cd.ch === "~" ? "del" : use === 2 ? "strong" : "em", children: finalize(inner) },
        prev: found, next: closer, seq: closer.seq - 0.5, dprev: null, dnext: null,
      };
      found.next = node;
      closer.prev = node;
      while (made.length > 0 && made[made.length - 1].depth <= depth) made.pop();
      made.push({ seq: node.seq, depth });
    } // else: too deep, the markers are used up and the content stays where it is
    if (opener.count === 0) {
      unlink(found);
      dunlink(found);
    }
    if (cd.count === 0) {
      const next: LNode | null = closer.dnext;
      unlink(closer);
      dunlink(closer);
      closer = next;
    }
  }
  items.length = 0;
  for (let x = root.next; x; x = x.next) items.push(x.it);
}

/** CommonMark allows 32 levels of parentheses in a link target; the limit also keeps a failed scan short. */
const MAX_PAREN_DEPTH = 32;
/** Longest link title we look for (a title is a few words; an unclosed quote must not make every `](` scan to the end). */
const MAX_TITLE = 1000;

/** Parses the `(dest "title")` part of an inline link. `pos` points at the `(`. Every scan stops early, so a failed attempt is cheap. */
function linkTail(src: string, pos: number): { href: string; title: string; end: number } | null {
  const n = src.length;
  let i = pos + 1;
  const skip = () => {
    while (i < n && /\s/.test(src[i])) i++;
  };
  skip();
  let href = "";
  if (src[i] === "<") {
    let j = i + 1;
    while (j < n && src[j] !== ">") {
      if (src[j] === "\n" || src[j] === "<") return null;
      j += src[j] === "\\" ? 2 : 1;
    }
    if (j >= n) return null;
    href = src.slice(i + 1, j);
    i = j + 1;
  } else {
    let depth = 0;
    const s = i;
    while (i < n) {
      const ch = src[i];
      if (ch === "\\" && i + 1 < n) i += 2;
      else if (ch === "(") {
        if (++depth > MAX_PAREN_DEPTH) return null;
        i++;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth--;
        i++;
      } else if (/\s/.test(ch)) break;
      else i++;
    }
    if (depth !== 0) return null;
    href = src.slice(s, i);
  }
  skip();
  let title = "";
  const q = src[i];
  if (q === '"' || q === "'" || q === "(") {
    const closeCh = q === "(" ? ")" : q;
    let j = i + 1;
    while (j < n && j - i <= MAX_TITLE && src[j] !== closeCh) j += src[j] === "\\" ? 2 : 1;
    if (j >= n || j - i > MAX_TITLE) return null;
    title = unescapeText(src.slice(i + 1, j));
    i = j + 1;
    skip();
  }
  if (src[i] !== ")") return null;
  return { href: unescapeText(href), title, end: i + 1 };
}

const RE_SPECIAL = /[\\`*_~[\]!<&\n]|https?:\/\/|www\./g;
const RE_URL = /(?:https?:\/\/|www\.)[^\s<]+/y;
const RE_EMAIL_AUTOLINK = /^<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/;
const RE_URL_AUTOLINK = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/;

/** Trims the trailing punctuation and unbalanced `)` that GFM does not count as part of a bare URL (one pass, linear). */
function trimUrl(url: string): string {
  let open = 0;
  let close = 0;
  for (let k = 0; k < url.length; k++) {
    const ch = url[k];
    if (ch === "(") open++;
    else if (ch === ")") close++;
  }
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    if ("?!.,:*_~'\";".includes(ch)) end--;
    else if (ch === ")" && close > open) {
      close--;
      end--;
    } else break;
  }
  return url.slice(0, end);
}

export function parseInline(src: string, ctx: Pick<Ctx, "defs">): MdInline[] {
  const items: Item[] = [];
  const n = src.length;
  let i = 0;

  const addText = (s: string) => {
    if (s === "") return;
    const last = items[items.length - 1];
    if (last && last.t === "text") last.text += s;
    else items.push({ t: "text", text: s });
  };

  /** Takes everything after `from` out of `items` as the content of a new node. */
  const closeAt = (from: number): MdInline[] => {
    const inner = items.splice(from + 1);
    processEmphasis(inner);
    return finalize(inner);
  };

  // Bracket bookkeeping, so that no step has to search the item list:
  /** Open `[` / `![` markers, innermost last. Dead ones are dropped lazily when they reach the top. */
  const brackets: Bracket[] = [];
  /** Positions of the open `<a>` markers, innermost last. */
  const anchors: number[] = [];
  /** A link was formed at this item index: the plain `[` markers below it can no longer start a link (links do not nest). */
  let barrier = 0;
  /** How many live plain `[` markers there are: a bare URL inside link text is not made a link. */
  let linkOpeners = 0;
  const isLive = (b: Bracket) => !b.dead && (b.image || b.idx >= barrier);
  const pushBracket = (image: boolean, pos: number) => {
    const b: Bracket = { t: "[", image, dead: false, pos, idx: items.length };
    items.push(b);
    brackets.push(b);
    if (!image) linkOpeners++;
  };
  /** Drops the brackets that were inside an item list tail that has just been taken out (everything after `idx`). */
  const dropBracketsAfter = (idx: number) => {
    while (brackets.length > 0 && brackets[brackets.length - 1].idx > idx) {
      const b = brackets.pop()!;
      if (!b.image && isLive(b)) linkOpeners--;
    }
  };
  /** End of the last `-->` found, so a run of `<!--` without one does not search to the end of the text each time. */
  let commentClose = -2;

  while (i < n) {
    RE_SPECIAL.lastIndex = i;
    const m = RE_SPECIAL.exec(src);
    if (!m) {
      addText(src.slice(i));
      break;
    }
    let hard = false;
    if (m.index > i) {
      let chunk = src.slice(i, m.index);
      if (m[0] === "\n") {
        // two or more spaces before a line break make it a hard break; the spaces themselves are dropped
        let e = chunk.length;
        while (e > 0 && chunk.charCodeAt(e - 1) === 32) e--;
        hard = chunk.length - e >= 2;
        chunk = chunk.slice(0, e);
      }
      addText(chunk);
    }
    i = m.index;
    const c = src[i];

    // bare URLs
    if (c === "h" || c === "w") {
      const prev = src[i - 1];
      RE_URL.lastIndex = i;
      const insideLink = anchors.length > 0 || linkOpeners > 0;
      const u = !insideLink && (prev === undefined || !/[\p{L}\p{N}]/u.test(prev)) ? RE_URL.exec(src) : null;
      if (u) {
        const url = trimUrl(u[0]);
        if (url.length > (url[0] === "w" ? 4 : 8)) {
          items.push({
            t: "link", href: url[0] === "w" ? "https://" + url : url, title: "", children: [{ t: "text", text: url }],
          });
          i += url.length;
          continue;
        }
      }
      addText(c);
      i++;
      continue;
    }

    switch (c) {
      case "\\": {
        const next = src[i + 1];
        if (next === "\n") {
          items.push({ t: "br" });
          i += 2;
        } else if (next !== undefined && ASCII_PUNCT.test(next)) {
          addText(next);
          i += 2;
        } else {
          addText("\\");
          i++;
        }
        break;
      }
      case "`": {
        let run = 1;
        while (src[i + run] === "`") run++;
        let j = i + run;
        let end = -1;
        while (j < n) {
          const k = src.indexOf("`", j);
          if (k < 0) break;
          let r = 1;
          while (src[k + r] === "`") r++;
          if (r === run) {
            end = k;
            break;
          }
          j = k + r;
        }
        if (end < 0) {
          addText("`".repeat(run));
          i += run;
          break;
        }
        let code = src.slice(i + run, end).replace(/\n/g, " ");
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") code = code.slice(1, -1);
        items.push({ t: "code", text: code });
        i = end + run;
        break;
      }
      case "*":
      case "_":
      case "~": {
        let run = 1;
        while (src[i + run] === c) run++;
        if (c === "~" && run > 2) {
          addText(src.slice(i, i + run));
          i += run;
          break;
        }
        const before = src[i - 1];
        const after = src[i + run];
        const wsAfter = isWs(after);
        const wsBefore = isWs(before);
        const pAfter = isPunct(after);
        const pBefore = isPunct(before);
        const leftFlanking = !wsAfter && (!pAfter || wsBefore || pBefore);
        const rightFlanking = !wsBefore && (!pBefore || wsAfter || pAfter);
        const canOpen = c === "_" ? leftFlanking && (!rightFlanking || pBefore) : leftFlanking;
        const canClose = c === "_" ? rightFlanking && (!leftFlanking || pAfter) : rightFlanking;
        items.push({ t: "delim", ch: c, count: run, orig: run, canOpen, canClose });
        i += run;
        break;
      }
      case "!":
        if (src[i + 1] === "[") {
          pushBracket(true, i + 2);
          i += 2;
        } else {
          addText("!");
          i++;
        }
        break;
      case "[":
        pushBracket(false, i + 1);
        i++;
        break;
      case "]": {
        while (brackets.length > 0 && !isLive(brackets[brackets.length - 1])) brackets.pop();
        const opener = brackets[brackets.length - 1];
        if (!opener) {
          addText("]");
          i++;
          break;
        }
        let href: string | null = null;
        let title = "";
        let end = i + 1;
        if (src[i + 1] === "(") {
          const t = linkTail(src, i + 1);
          if (t) {
            href = t.href;
            title = t.title;
            end = t.end;
          }
        }
        if (href === null && ctx.defs.size > 0) {
          // reference link: [text][label], [text][] or [text]. A label is at most 999 characters.
          let label = i - opener.pos <= MAX_LABEL ? src.slice(opener.pos, i) : "";
          let after = i + 1;
          if (src[i + 1] === "[") {
            const close = src.indexOf("]", i + 2);
            if (close >= 0 && close - i <= MAX_LABEL && !src.slice(i + 2, close).includes("[")) {
              const l = src.slice(i + 2, close);
              if (l.trim() !== "") label = l;
              after = close + 1;
            }
          }
          const def = label ? ctx.defs.get(normLabel(label)) : undefined;
          if (def) {
            href = def.href;
            title = def.title;
            end = after;
          }
        }
        brackets.pop();
        if (!opener.image) linkOpeners--;
        if (href === null) {
          opener.dead = true;
          addText("]");
          i++;
          break;
        }
        const o = opener.idx;
        while (anchors.length > 0 && anchors[anchors.length - 1] > o) anchors.pop();
        const children = closeAt(o);
        items.pop(); // the opener
        if (opener.image) {
          items.push({ t: "image", src: href, alt: inlineText(children), title });
          barrier = Math.min(barrier, o);
        } else {
          items.push({ t: "link", href, title, children });
          barrier = o; // links do not nest: the plain `[` markers before this link are dead, those inside it are gone
          linkOpeners = 0;
        }
        i = end;
        break;
      }
      case "<": {
        const rest = src.slice(i, i + 2000);
        const email = RE_EMAIL_AUTOLINK.exec(rest);
        if (email) {
          items.push({ t: "link", href: "mailto:" + email[1], title: "", children: [{ t: "text", text: email[1] }] });
          i += email[0].length;
          break;
        }
        const auto = RE_URL_AUTOLINK.exec(rest);
        if (auto) {
          items.push({ t: "link", href: auto[1], title: "", children: [{ t: "text", text: auto[1] }] });
          i += auto[0].length;
          break;
        }
        if (rest.startsWith("<!--")) {
          if (commentClose !== -1 && commentClose < i + 4) commentClose = src.indexOf("-->", i + 4);
          const close = commentClose;
          if (close >= 0) {
            i = close + 3;
            break;
          }
        }
        const tag = RE_TAG.exec(rest);
        if (tag) {
          const closing = tag[1] === "/";
          const name = tag[2].toLowerCase();
          const attrs = closing ? {} : attributes(tag[3]);
          i += tag[0].length;
          if (name === "br") items.push({ t: "br" });
          else if (name === "img" && !closing) items.push({ t: "image", src: attrs.src ?? "", alt: attrs.alt ?? "", title: attrs.title ?? "" });
          else if (name === "a") {
            if (!closing) {
              anchors.push(items.length);
              items.push({ t: "a", href: attrs.href ?? "", title: attrs.title ?? "" });
            } else {
              const o = anchors.pop();
              if (o !== undefined) {
                const open = items[o] as AnchorOpen;
                dropBracketsAfter(o);
                const children = closeAt(o);
                items.pop();
                barrier = Math.min(barrier, o);
                if (open.href) items.push({ t: "link", href: open.href, title: open.title, children });
                else for (const child of children) items.push(child);
              }
            }
          } else if (!HARMLESS_TAGS.has(name)) addText(tag[0]);
          break;
        }
        addText("<");
        i++;
        break;
      }
      case "&": {
        const ent = decodeEntity(src.slice(i, i + 40));
        if (ent !== null) {
          addText(ent);
          i += src.indexOf(";", i) - i + 1;
        } else {
          addText("&");
          i++;
        }
        break;
      }
      case "\n": {
        if (hard) items.push({ t: "br" });
        else addText("\n");
        i++;
        while (src[i] === " ") i++;
        break;
      }
      default:
        addText(c);
        i++;
    }
  }
  processEmphasis(items);
  return finalize(items);
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Parses a Markdown document. Never throws. Every scan is bounded (link targets and titles, labels, tags) or amortised
 * (emphasis, brackets), so the time grows linearly with the text; `markdown.test.ts` has a timing test for each known worst case.
 */
export function parseMarkdown(source: string): MdDoc {
  const ctx: Ctx = { defs: new Map(), pending: [], headings: [] };
  const lines = source
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .map(expandIndent);
  const { blocks } = parseContainer(lines, ctx, 0);
  for (const [target, raw] of ctx.pending) for (const node of parseInline(raw, ctx)) target.push(node);
  const seen = new Map<string, number>();
  for (const h of ctx.headings) {
    const base = slugify(inlineText(h.children));
    const k = seen.get(base) ?? 0;
    seen.set(base, k + 1);
    h.slug = k === 0 ? base : `${base}-${k}`;
  }
  return { blocks };
}
