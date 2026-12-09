/**
 * INJECTED FUNCTIONS.
 *
 * Everything in this file is serialized by `chrome.scripting.executeScript`
 * and evaluated inside the USER'S PAGE, not the panel. Three consequences,
 * all of them absolute:
 *
 *   1. NO closing over module scope. A bundler is free to rewrite a function
 *      body to reference a hoisted helper or an import, and the page has no
 *      such binding — you get a ReferenceError in the PAGE's console, which
 *      you are not looking at. Pass everything through `args`.
 *   2. NO imports. Type-only imports are fine; they are erased.
 *   3. Only JSON crosses back. A DOM node cannot, which is why the field
 *      resolver stamps an attribute and the writer re-finds it by that stamp.
 *   4. NO NESTED NAMED FUNCTIONS. This one is a build-layer trap and it is not
 *      obvious: `esbuild: { keepNames: true }` in vite.config.mjs rewrites
 *      every named function — declaration, named expression, AND arrow
 *      assigned to a const — into `__name(fn, "original")`. Inside an injected
 *      function that `__name` helper is a module-scope reference the page does
 *      not have, so the whole function throws on injection. Measured, not
 *      assumed: an **object literal of methods** (`const h = { tidy(s) {…} }`)
 *      is the one form esbuild leaves alone, so shared helpers go there. See
 *      resolve-field.ts, which is the only injected function big enough to
 *      need any, and scripts/injected-gate.mjs, which caught this.
 *
 * The legacy extension was structurally immune to (1) and (4) because it had
 * no build step. This one is not, which is why the rules are written here
 * rather than assumed.
 */

export interface PagePayload {
  url: string;
  title: string;
  text: string;
}

/** Injected. The whole page as text, plus its URL. */
export function ccGrabPayload(): PagePayload {
  return {
    url: location.href,
    title: document.title || '',
    text: document.body ? document.body.innerText : '',
  };
}

/**
 * One cross-origin iframe the panel could not read, as measured in the page.
 *
 * FACTS ONLY. The rule that turns these into "this one could hold the form"
 * lives in domain/unreachable-frames.ts, where it can be tested; nothing in
 * this file can be, because it only ever runs inside a page.
 */
export interface UnreachableFrame {
  /**
   * Hostname of the frame's resolved `src`, lowercased — or '' when there is
   * none a sentence could point at (about:blank, srcdoc, javascript:).
   */
  host: string;
  /** Rendered size in whole CSS pixels. 0×0 for display:none. */
  width: number;
  height: number;
  /**
   * Rendered somewhere inside the document: not display:none, not
   * visibility:hidden, not parked off the document's own edge.
   */
  visible: boolean;
  /**
   * It, or an ancestor, is `position: fixed` — pinned to the viewport rather
   * than in the document flow. Chat widgets, consent overlays and sticky ads
   * are; application forms are not.
   */
  fixed: boolean;
}

/**
 * Injected. Reports every cross-origin iframe, with enough geometry to judge it.
 *
 * `allFrames: true` reaches same-origin subframes only, so an embedded ATS
 * form (Greenhouse inside company.com/careers is the classic) is invisible.
 * Knowing WHICH frames were unreadable is what lets the UI say "the form may
 * be inside boards.greenhouse.io" instead of "nothing found" — the same words
 * for a permission boundary and for user error is the worst possible
 * diagnostic.
 *
 * This used to return a bare COUNT, and the count was always ≥ 1: every ad
 * slot, analytics beacon, consent manager and chat widget on a commercial job
 * board is a cross-origin iframe too (CCEXT-62). So the panel told the user
 * their form was inside a frame it could not read while sitting on a listing
 * page that had no form at all. A per-frame report is what lets a pure
 * function decide which — if any — could plausibly hold a form, and name it.
 *
 * Measures, does not classify. The thresholds live in domain/ so they can be
 * tested.
 */
export function ccReportUnreachableFrames(): UnreachableFrame[] {
  const out: UnreachableFrame[] = [];
  const frames = document.querySelectorAll('iframe');
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame) continue;

    let reachable = false;
    try {
      // Cross-origin frames throw here rather than returning null in some
      // engines, so both paths have to count as unreachable — that IS the
      // signal.
      reachable = !!frame.contentDocument;
    } catch {
      reachable = false;
    }
    if (reachable) continue;

    // The IDL `src` is the RESOLVED URL, so a relative attribute still yields
    // a host. about:blank, srcdoc and javascript: have no hostname and are
    // reported as '' — real, unreadable, and impossible to name.
    let host = '';
    try {
      if (frame.src) host = new URL(frame.src).hostname.toLowerCase();
    } catch {
      host = '';
    }

    const rect = frame.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);

    const style = getComputedStyle(frame);
    const visible =
      width > 0 &&
      height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      // Parked off the document's own edge (`left: -9999px`) is the other way
      // to hide a frame without display:none. Scrolled past is NOT this: the
      // rect is viewport-relative, so the scroll is added back first.
      rect.right + window.scrollX > 0 &&
      rect.bottom + window.scrollY > 0;

    // Walk UP for `fixed`. A chat widget's iframe is an ordinary element; the
    // DIV pinning it to the corner is what carries `position: fixed`, and the
    // same goes for a consent overlay or a sticky ad. An embedded application
    // form sits in the document flow — nobody pins one.
    let fixed = false;
    for (let el: Element | null = frame; el && !fixed; el = el.parentElement) {
      if (getComputedStyle(el).position === 'fixed') fixed = true;
    }

    out.push({ host, width, height, visible, fixed });
  }
  return out;
}
