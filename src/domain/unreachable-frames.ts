import type { UnreachableFrame } from '../injected/grab-payload.ts';

/**
 * Which unreadable frames could plausibly hold the application form, and what
 * to tell the user about them. Pure, so the rule is tested rather than trusted.
 *
 * THE BUG THIS REPLACES (CCEXT-62): the scan note said "This form is inside an
 * embedded frame the extension can't read" whenever ANY cross-origin iframe
 * existed. On a commercial job board one always does — ad slots, analytics
 * beacons, consent managers, chat widgets — so a job LISTING with no form at
 * all sent the user hunting for a frame that held nothing, in the voice the
 * panel reserves for things it knows.
 *
 * The bar is raised from "an iframe exists" to "an iframe is shaped like a
 * form", and the message NAMES the host so the user can check it: "may be
 * inside boards.greenhouse.io" is falsifiable; "is inside an embedded frame"
 * was not.
 *
 * NO ATS HOST LIST, deliberately. The extension's per-host knowledge
 * (data/selectors.ts) is fetched from the api one host at a time — a network
 * call this path must not make — and the static `REFERRER_HOSTS` there are
 * aggregators (LinkedIn, Indeed), which is where a form is NOT. Size and flow
 * carry the decision; the named host carries the correction when size gets it
 * wrong.
 */

/**
 * The smallest rendered box this treats as a possible form, in CSS pixels.
 *
 * Chosen against the IAB ad units, which are the false-positive population:
 * medium rectangle 300×250, large rectangle 336×280, half page 300×600,
 * portrait 300×1050, skyscraper 160×600, leaderboard 728×90, billboard
 * 970×250, mobile banner 320×50 — plus a default YouTube embed at 560×315.
 * Every one of those is under 400 on at least one side (the tall ones are
 * narrow, the wide ones are short), while an embedded application form
 * (Greenhouse's `embed/job_app`, Ashby's `?embed=js`, Workable, Lever) is a
 * content column: ≥ ~500 wide on a desktop page and far taller than 400 once
 * ten fields and a resume upload are in it.
 *
 * The ticket's sketch was 300×200. That admits a half-page ad, a billboard
 * and a medium rectangle, which is most of what a job board carries.
 *
 * What still passes: a large responsive video embed (800×450) and anything
 * else big and in-flow. Accepted — the message names the host, so "may be
 * inside www.youtube.com" is a claim the user can dismiss at a glance, where
 * the old wording could not be checked at all.
 */
export const FORM_FRAME_MIN_WIDTH = 400;
export const FORM_FRAME_MIN_HEIGHT = 400;

/** The note when nothing suggests a form anywhere the panel cannot look. */
export const NO_QUESTIONS_NOTE = 'No labelled questions found on this page.';

/**
 * Could this unreadable frame plausibly hold the application form?
 *
 * Big enough on both sides, actually rendered, and in the document flow. A
 * `position: fixed` frame is a chat widget, a consent overlay or a sticky ad
 * — nobody pins an application form to the viewport — so it is out even when
 * it is large.
 */
export function isFormSized(frame: UnreachableFrame): boolean {
  return (
    frame.visible &&
    !frame.fixed &&
    frame.width >= FORM_FRAME_MIN_WIDTH &&
    frame.height >= FORM_FRAME_MIN_HEIGHT
  );
}

/**
 * The frames worth naming, largest first.
 *
 * Largest first because when several qualify the form is almost always the
 * biggest thing on the page, and it should lead the sentence. `filter` copies,
 * so the sort never touches the caller's array.
 */
export function formCandidates(frames: readonly UnreachableFrame[]): UnreachableFrame[] {
  return frames
    .filter(isFormSized)
    .sort((a, b) => b.width * b.height - a.width * a.height);
}

/**
 * What the picker says after a scan found no questions.
 *
 *   - nothing form-shaped among the unreadable frames → the plain note. Ad
 *     slots and beacons alone never earn the frame claim; that was the bug.
 *   - form-shaped frames with a host → name it. "May", because a size test is
 *     a heuristic, and the name is what lets the user tell a form from a
 *     video.
 *   - form-shaped but nameless (srcdoc, about:blank) → the frame claim without
 *     a name. Weaker, but still true, and "no questions" would still read as
 *     "you did it wrong".
 */
export function scanNoteFor(frames: readonly UnreachableFrame[]): string {
  const candidates = formCandidates(frames);
  if (!candidates.length) return NO_QUESTIONS_NOTE;

  const hosts = distinctHosts(candidates);
  if (!hosts.length) {
    return "The form may be inside an embedded frame this extension can't read. Generate the answer here and copy it across.";
  }
  return `The form may be inside ${listHosts(hosts)}, which this extension can't read. Generate the answer here and copy it across.`;
}

/** Each host once, in the order given — which is largest frame first. */
function distinctHosts(sorted: readonly UnreachableFrame[]): string[] {
  const out: string[] = [];
  for (const frame of sorted) {
    if (frame.host && !out.includes(frame.host)) out.push(frame.host);
  }
  return out;
}

/** "a", "a or b", "a, b or c". */
function listHosts(hosts: readonly string[]): string {
  if (hosts.length <= 1) return hosts[0] ?? '';
  const last = hosts[hosts.length - 1] ?? '';
  return `${hosts.slice(0, -1).join(', ')} or ${last}`;
}
