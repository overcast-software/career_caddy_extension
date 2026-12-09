/**
 * Which sections exist, and which one is showing.
 *
 * Small enough to have lived in the workbench, and deliberately does not:
 * "is this section visible?" is now answered in two places at once — the tab
 * bar and the section body — and the moment those two disagree the panel
 * renders nothing at all. One pure answer, imported twice, cannot disagree
 * with itself.
 *
 * Pure so the fallback below is testable. It fires on a state that is
 * genuinely hard to reach by hand (a persisted tab that is no longer
 * rendered), which is exactly the kind of rule that quietly rots when the only
 * way to check it is to reproduce it in a browser.
 */

export interface SectionSpec {
  id: string;
  /** The accordion header. Also the tab label, unless `short` overrides it. */
  title: string;
  /**
   * The tab label.
   *
   * Tabs and accordion headers have completely different budgets: the
   * accordion has the panel's full width, a tab has that width divided by
   * however many tabs there are. "This page" and "Answer desk" wrapped to two
   * lines while "Applications" did not, giving the strip uneven heights and a
   * ragged baseline (CCEXT-88). Rather than shorten the accordion's headers to
   * fit a constraint that is not theirs, a section may carry both.
   */
  short?: string;
  /** One line shown while collapsed, so a shut section still tells you something. */
  summary?: string;
  /**
   * Rendered only for a staff user.
   *
   * Doug, 2026-08-25: *"diagnostics is for me or super user anyway."* Gating
   * it is worth more than it looks — it takes a normal user from four tabs to
   * three, which is the difference between a strip that wraps and one that
   * does not.
   */
  staffOnly?: boolean;
}

/** Drop the sections this user is not entitled to see. */
export function visibleSections(
  sections: readonly SectionSpec[],
  isStaff: boolean,
): SectionSpec[] {
  return sections.filter((s) => !s.staffOnly || isStaff);
}

/**
 * The active tab, resolved against what is actually on screen.
 *
 * `layout.activeId` is persisted to `chrome.storage.local` and survives
 * everything — including losing staff, which un-renders the section it may be
 * pointing at. Nothing else would catch that: every section would ask "am I
 * the active one?", every section would correctly answer no, and the panel
 * would come up **blank** with no error anywhere. Falling back to the first
 * visible section turns an invisible dead end into a shrug.
 *
 * Returns `''` for an empty list rather than throwing. A panel with no
 * sections at all is a bug elsewhere, and crashing the render is a worse way
 * to report it than showing nothing.
 */
export function resolveActiveId(
  sections: readonly SectionSpec[],
  activeId: string,
): string {
  if (sections.some((s) => s.id === activeId)) return activeId;
  return sections[0]?.id ?? '';
}

/** What the tab strip prints. */
export function tabLabel(spec: SectionSpec): string {
  return spec.short ?? spec.title;
}

/**
 * Which layout the panel is in. Defined here rather than in state/layout.ts
 * so the switch rule below (`carryPlace`) can be pure and tested; state
 * re-exports it, so callers still import it from there.
 */
export type LayoutMode = 'accordion' | 'tabs';

/**
 * Accordion: the ONE open section, or `null` when every section is collapsed.
 *
 * A single id, not a Set — the type is the fix for CCEXT-104. The first cut
 * kept a `Set<string>` and toggled membership, which is a disclosure set:
 * opening a section never closed its sibling, so the panel "just gets bigger
 * and noisier" (Doug, 2026-08-25). Holding one id makes a multi-open
 * accordion unrepresentable rather than merely avoided.
 */
export type OpenId = string | null;

/**
 * The accordion's whole state machine: what is open after a header click.
 *
 * Opening a section closes whichever was open. Clicking the OPEN section's
 * header collapses it and leaves none open — allowed on purpose, because the
 * headers carry live summaries (the host, "2/5 answered", tracked state), so
 * a fully collapsed panel still reports the page, in four lines instead of a
 * scroll.
 */
export function toggleOpen(open: OpenId, clicked: string): OpenId {
  return open === clicked ? null : clicked;
}

/**
 * Where the user is, in both layouts' terms. Tabs always has exactly one
 * active section; the accordion has one or none.
 */
export interface Place {
  activeId: string;
  openId: OpenId;
}

/**
 * Carry the user's place across a layout switch instead of resetting it.
 *
 *   accordion → tabs   the open section becomes the active tab. If none is
 *                      open, the previous active tab stands — tabs cannot
 *                      show nothing.
 *   tabs → accordion   the active tab opens.
 *
 * With one open section both directions are exact, so a round-trip lands
 * where it started. The Set version took `[...openIds][0]` — "whichever was
 * clicked first" — which was lossy whenever more than one was open.
 */
export function carryPlace(to: LayoutMode, place: Place): Place {
  if (to === 'tabs') {
    return { activeId: place.openId ?? place.activeId, openId: place.openId };
  }
  return { activeId: place.activeId, openId: place.activeId };
}

/**
 * Collapse a SET of open ids to the one the accordion will show.
 *
 * The rule: the first id in SECTION ORDER that the set contains. Section
 * order is the only ordering both ends agree on — a Set iterates in insertion
 * order, which is whatever click sequence built it, and an array read back
 * from storage is whatever that Set happened to be. Resolving against the
 * rendered order gives the same answer however the ids got there, and drops
 * an id for a section this user can no longer see (a stale `diagnostics`
 * after losing staff). Returns `null` when none is on screen — unlike
 * resolveActiveId, all-collapsed is a legitimate accordion state.
 *
 * Be clear about what this is for. The ticket assumed a pre-CCEXT-104 build
 * had persisted `openIds` and that an upgrade would read several back; the
 * history says it never did — only the mode and two card preferences are
 * stored, and the open section defaults to `page` on every boot. So nothing
 * calls this today. It is the rule to apply if the open section is ever
 * persisted (CCEXT-80 decides whether it should be), written down and tested
 * once rather than re-derived at the storage boundary later.
 */
export function resolveOpenId(
  sections: readonly SectionSpec[],
  ids: Iterable<string>,
): OpenId {
  const open = new Set(ids);
  return sections.find((s) => open.has(s.id))?.id ?? null;
}
