/**
 * Markdown preview: the text is parsed once per source (`markdown.ts`, a tree, never HTML) and the DOM is built through Solid
 * JSX only, so nothing in the document can inject markup or script. Links open in the system browser (http, https, mailto),
 * `#anchor` links scroll to the heading, relative links only show their target. Images: a relative one is asked from
 * `resolveImage` (a data or blob URL, or null), anything else shows its alt text as a chip (remote images are never loaded).
 */
import { createMemo, createResource, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { languageFor, segmentsOf, tokenize } from "../../diff/syntax";
import "./markdown.css";
import { fenceExtension, linkKind, parseMarkdown, resolveRelative, type MdBlock, type MdInline, type MdListItem } from "./markdown";

export interface MarkdownViewProps {
  /** The Markdown text. */
  source: string;
  /** Path of the document in the repository ("docs/README.md"): relative images and links are resolved against its folder. */
  path: string;
  class?: string;
  /** Loads a repository file (path relative to the repository root) as an image: a `data:image/...` or `blob:` URL, or null. */
  resolveImage?: (relPath: string) => Promise<string | null>;
}

/** Above this many top-level blocks the browser skips layout of what is off screen (`content-visibility`). */
const BIG_DOC = 300;
/** Code blocks longer than this are shown without colours. */
const MAX_HIGHLIGHT_LINES = 3000;

const canOpenLinks: boolean = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Opens a URL with the system browser through the opener plugin (desktop app only), as `features/details/links.ts` does. */
async function openExternal(url: string): Promise<void> {
  if (!canOpenLinks) return;
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

/** Only image data the view can show without reaching for the network. */
function safeImageUrl(url: string | null): string | null {
  if (!url) return null;
  return /^(data:image\/|blob:)/i.test(url) ? url : null;
}

interface Env {
  path: () => string;
  resolveImage: () => MarkdownViewProps["resolveImage"];
}

function fileName(url: string): string {
  const clean = url.split(/[?#]/)[0].replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

function Img(props: { node: Extract<MdInline, { t: "image" }>; env: Env }): JSX.Element {
  const rel = () => (linkKind(props.node.src) === "relative" && props.env.resolveImage() ? resolveRelative(props.env.path(), props.node.src) : null);
  const [url] = createResource(rel, async (p) => {
    try {
      return safeImageUrl((await props.env.resolveImage()?.(p)) ?? null);
    } catch {
      return null;
    }
  });
  const label = () => props.node.alt || fileName(props.node.src) || "image";
  return (
    <Show
      when={url()}
      fallback={
        <span class="dg-md-img-chip" title={props.node.title || props.node.src}>
          {label()}
        </span>
      }
    >
      {(u) => <img class="dg-md-img" src={u()} alt={props.node.alt} title={props.node.title || undefined} loading="lazy" draggable={false} />}
    </Show>
  );
}

function renderInline(nodes: readonly MdInline[], env: Env): JSX.Element[] {
  return nodes.map((n): JSX.Element => {
    switch (n.t) {
      case "text":
        return n.text;
      case "code":
        return <code class="dg-md-code">{n.text}</code>;
      case "br":
        return <br />;
      case "em":
        return <em>{renderInline(n.children, env)}</em>;
      case "strong":
        return <strong>{renderInline(n.children, env)}</strong>;
      case "del":
        return <del>{renderInline(n.children, env)}</del>;
      case "image":
        return <Img node={n} env={env} />;
      case "link": {
        const kind = linkKind(n.href);
        if (kind === "unsafe") return <span title={n.title || undefined}>{renderInline(n.children, env)}</span>;
        const interactive = kind === "external" || kind === "anchor";
        return (
          <a
            class={"dg-md-link is-" + kind}
            data-md-kind={kind}
            data-md-href={n.href.trim()}
            title={n.title ? `${n.title} (${n.href})` : n.href}
            tabindex={interactive ? 0 : undefined}
            role="link"
          >
            {renderInline(n.children, env)}
          </a>
        );
      }
    }
  });
}

function CodeBlock(props: { lang: string; text: string }): JSX.Element {
  const lines = props.text.split("\n");
  const ext = fenceExtension(props.lang);
  const lang = ext && lines.length <= MAX_HIGHLIGHT_LINES ? languageFor("x." + ext) : null;
  const body = lines.map((line, i) => {
    const segs = lang ? segmentsOf(line, tokenize(lang, line), []) : [{ text: line, kind: undefined }];
    return (
      <>
        {segs.map((s) => (s.kind ? <span class={"dg-md-t-" + s.kind}>{s.text}</span> : s.text))}
        {i < lines.length - 1 ? "\n" : ""}
      </>
    );
  });
  return (
    <pre class="dg-md-pre" data-lang={props.lang || undefined}>
      <code>{body}</code>
    </pre>
  );
}

function renderItem(item: MdListItem, env: Env): JSX.Element {
  return (
    <li class={item.checked !== null ? "dg-md-task" : undefined}>
      <Show when={item.checked !== null}>
        <input class="dg-md-check" type="checkbox" checked={item.checked === true} disabled tabindex={-1} />
      </Show>
      {renderBlocks(item.children, env)}
    </li>
  );
}

function renderBlock(b: MdBlock, env: Env): JSX.Element {
  switch (b.t) {
    case "heading":
      return (
        <Dynamic component={"h" + b.level} class={"dg-md-h dg-md-h" + b.level} data-md-slug={b.slug}>
          {renderInline(b.children, env)}
        </Dynamic>
      );
    case "paragraph":
      return <p class="dg-md-p">{renderInline(b.children, env)}</p>;
    case "code":
      return <CodeBlock lang={b.lang} text={b.text} />;
    case "quote":
      return <blockquote class="dg-md-quote">{renderBlocks(b.children, env)}</blockquote>;
    case "hr":
      return <hr class="dg-md-hr" />;
    case "list":
      return (
        <Dynamic component={b.ordered ? "ol" : "ul"} class={"dg-md-list" + (b.tight ? " is-tight" : "")} start={b.ordered && b.start !== 1 ? b.start : undefined}>
          {b.items.map((it) => renderItem(it, env))}
        </Dynamic>
      );
    case "table":
      return (
        <div class="dg-md-table-wrap">
          <table class="dg-md-table">
            <thead>
              <tr>
                {b.head.map((cell, k) => (
                  <th style={{ "text-align": b.align[k] ?? undefined }}>{renderInline(cell, env)}</th>
                ))}
              </tr>
            </thead>
            <Show when={b.rows.length > 0}>
              <tbody>
                {b.rows.map((row) => (
                  <tr>
                    {row.map((cell, k) => (
                      <td style={{ "text-align": b.align[k] ?? undefined }}>{renderInline(cell, env)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Show>
          </table>
        </div>
      );
  }
}

function renderBlocks(blocks: readonly MdBlock[], env: Env): JSX.Element[] {
  return blocks.map((b) => renderBlock(b, env));
}

export function MarkdownView(props: MarkdownViewProps): JSX.Element {
  let root!: HTMLDivElement;
  const doc = createMemo(() => parseMarkdown(props.source));
  const env: Env = { path: () => props.path, resolveImage: () => props.resolveImage };
  const nodes = createMemo(() => {
    props.path; // relative images follow the document
    return renderBlocks(doc().blocks, env);
  });

  const scrollToAnchor = (href: string) => {
    let slug = href.replace(/^#/, "");
    try {
      slug = decodeURIComponent(slug);
    } catch {
      /* keep as written */
    }
    slug = slug.toLowerCase().replace(/^user-content-/, "");
    for (const el of root.querySelectorAll<HTMLElement>("[data-md-slug]")) {
      if (el.dataset.mdSlug === slug) {
        el.scrollIntoView({ block: "start" });
        return;
      }
    }
  };

  const activate = (a: HTMLElement) => {
    const href = a.dataset.mdHref ?? "";
    if (a.dataset.mdKind === "anchor") scrollToAnchor(href);
    else if (a.dataset.mdKind === "external") void openExternal(href).catch(() => undefined);
  };

  const onClick = (e: MouseEvent) => {
    const a = (e.target as Element | null)?.closest<HTMLElement>("a[data-md-kind]");
    if (!a || !root.contains(a)) return;
    e.preventDefault();
    if (e.button !== 0) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().length > 0 && a.contains(sel.anchorNode)) return; // the user is selecting the link text
    activate(a);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    const a = (e.target as Element | null)?.closest<HTMLElement>("a[data-md-kind]");
    if (!a) return;
    e.preventDefault();
    activate(a);
  };

  return (
    <div ref={root} class={"dg-md dg-selectable" + (props.class ? " " + props.class : "")} onClick={onClick} onKeyDown={onKeyDown}>
      <div class={"dg-md-doc" + (doc().blocks.length > BIG_DOC ? " is-big" : "")}>
        {nodes()}
      </div>
    </div>
  );
}
