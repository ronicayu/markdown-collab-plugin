// Reduced-motion-aware `scrollIntoView`, shared by every webview surface.
//
// `scrollIntoView({ behavior: "smooth" })` is decoration, not information: a
// user who has "reduce motion" on at the OS level shouldn't get it back just
// because a webview added another jump target. Every call site under
// src/webview/, src/pr/webview/, and src/webviewShared/ must go through this — see
// src/test/reducedMotionGuard.test.ts.

//
// Only the pane around the element scrolls. The browser's own `scrollIntoView`
// also scrolls every frame outside the webview, which moved the whole view up
// by a few pixels and cropped its toolbar.

function scrollPane(el: Element): Element | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement;
}

export function smoothScrollIntoView(el: Element, block: "start" | "center" | "nearest"): void {
  const behavior: ScrollBehavior = matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
  const pane = scrollPane(el);
  if (!pane) return;
  const at = el.getBoundingClientRect();
  const top = pane === document.scrollingElement ? 0 : pane.getBoundingClientRect().top + pane.clientTop;
  const above = at.top - top;
  const below = at.bottom - (top + pane.clientHeight);
  const by =
    block === "center"
      ? (above + below) / 2
      : block === "start" || above < 0 || at.height > pane.clientHeight
        ? above
        : Math.max(0, below);
  pane.scrollBy({ top: by, behavior });
}
