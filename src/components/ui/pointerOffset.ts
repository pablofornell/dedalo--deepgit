/**
 * Which character of an `<input>` or `<textarea>` is under the pointer. The browser has no call for it
 * (`caretPositionFromPoint` does not look inside form fields), so a hidden copy of the field is laid out exactly over
 * it: same box, font, padding, wrapping and scroll position. The rectangle of each character of the copy is then
 * compared with the pointer. The copy lives only for the call.
 */

/** Longer texts are not measured (each character costs a layout rectangle). */
const MAX_CHARS = 20000;

/** The computed styles that change where a character lands. */
const COPIED = [
  "direction", "textAlign", "textIndent", "textTransform", "letterSpacing", "wordSpacing", "tabSize", "lineHeight",
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "fontStretch", "fontKerning", "fontFeatureSettings",
  "fontVariationSettings", "overflowWrap", "wordBreak", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
] as const;

/**
 * Index (UTF-16, as `selectionStart`) of the character whose box contains the client point `x, y`, or null when the
 * pointer is not over a character: outside the field, over padding, below the last line or past the end of a line.
 * In a one-line input only `x` matters, because the text is centred in the box.
 */
export function charIndexAtPoint(el: HTMLInputElement | HTMLTextAreaElement, x: number, y: number): number | null {
  const text = el.value;
  if (text.length === 0 || text.length > MAX_CHARS) return null;
  const box = el.getBoundingClientRect();
  if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return null;

  const multiline = el instanceof HTMLTextAreaElement;
  const css = getComputedStyle(el);
  const mirror = document.createElement("div");
  const s = mirror.style;
  for (const name of COPIED) s[name] = css[name];
  s.position = "fixed";
  s.left = `${box.left}px`;
  s.top = `${box.top}px`;
  s.width = `${el.offsetWidth}px`;
  s.height = `${el.offsetHeight}px`;
  s.boxSizing = "border-box";
  s.borderStyle = "solid";
  s.borderColor = "transparent";
  s.overflow = "hidden";
  s.visibility = "hidden";
  s.pointerEvents = "none";
  s.whiteSpace = multiline ? "pre-wrap" : "pre";
  if (!multiline) {
    // the text of an input sits in the middle of the box
    s.display = "flex";
    s.alignItems = "center";
  }
  // the space of a scroll bar is taken from the text area
  const bar = el.offsetWidth - el.clientWidth - (parseFloat(css.borderLeftWidth) || 0) - (parseFloat(css.borderRightWidth) || 0);
  if (bar > 0) s.paddingRight = `${(parseFloat(css.paddingRight) || 0) + bar}px`;

  const node = document.createTextNode(text);
  if (multiline) mirror.appendChild(node);
  else {
    const line = document.createElement("span");
    line.appendChild(node);
    mirror.appendChild(line);
  }
  document.body.appendChild(mirror);
  try {
    mirror.scrollTop = el.scrollTop;
    mirror.scrollLeft = el.scrollLeft;
    const range = document.createRange();
    for (let i = 0; i < text.length; ) {
      const len = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
      range.setStart(node, i);
      range.setEnd(node, i + len);
      for (const r of range.getClientRects()) {
        if (x >= r.left && x < r.right && (!multiline || (y >= r.top && y < r.bottom))) return i;
      }
      i += len;
    }
    return null;
  } finally {
    mirror.remove();
  }
}
