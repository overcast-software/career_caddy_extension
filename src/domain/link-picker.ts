import type { JobPost } from './job-post.ts';

/**
 * The link picker's pure half: what a row IS to this page, what the result
 * region should SAY, and what a finished link should REPORT.
 *
 * All three used to be template helpers or inline literals in
 * components/link-card.gts, which is where CCEXT-103 found a branch chain that
 * handled three of five states and rendered the other two as blank space —
 * and a screenshot of exactly that blank. Pulled here so the matrix is
 * enumerated by a test rather than by someone counting `{{else if}}` lines,
 * and so a sixth state fails the typecheck instead of quietly bringing the
 * blank back.
 */

export type PickerState = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

/**
 * Is this page ALREADY the post's apply link?
 *
 * CCEXT-93. The exact complement of the clause that hid it: `wouldReplaceApplyUrl`
 * is `applyUrl && applyUrl !== candidate`, so the one row the user most needed
 * flagged — the post this page is already linked to — was the one row
 * guaranteed to render unmarked, identical to a fresh post with no link at
 * all. Three relationship states, two of them drawn alike and meaning
 * opposite things.
 *
 * Takes the page URL as an argument rather than reading it, because the caller
 * must pass the LIVE one: the panel outlives navigation, and a captured URL
 * would badge the wrong row after a tab switch.
 */
export function isCurrentLink(post: JobPost, pageUrl: string): boolean {
  return !!post.applyUrl && post.applyUrl === pageUrl;
}

/** What the region under the search box shows: the rows, or one sentence. */
export interface PickerRegion {
  rows: boolean;
  /** Empty only while `rows` is true. Blank otherwise IS the bug. */
  message: string;
}

const ROWS: PickerRegion = { rows: true, message: '' };
const say = (message: string): PickerRegion => ({ rows: false, message });

/**
 * What the result region should say, for every state × term × freshness.
 *
 * `resultsAreCurrent` is "do the rows on screen answer the term in the box" —
 * false during the debounce window and the fetch. While it is false the
 * region says Searching… whatever the state, because rows (or a no-match
 * message) describing the PREVIOUS term are a lie about the current one. The
 * old chain covered that for `ready` and not for `empty`, so one keystroke
 * after a no-match search left "No posts match" on screen about a query the
 * user had already moved past.
 *
 * `error` says little here on purpose: the picker's status line carries the
 * reason, and repeating it would read as two failures. `idle` should never be
 * visible — the state drives a load the moment the disclosure is open — but if
 * it ever is, it says how to get out rather than saying nothing.
 *
 * The `never` in the default arm is the exhaustiveness check: add a sixth
 * PickerState and this does not compile until it has an answer for it.
 */
export function pickerRegion(
  state: PickerState,
  term: string,
  resultsAreCurrent: boolean,
): PickerRegion {
  switch (state) {
    case 'loading':
      return say('Searching…');
    case 'ready':
      return resultsAreCurrent ? ROWS : say('Searching…');
    case 'empty':
      if (!resultsAreCurrent) return say('Searching…');
      // Different words for "your search matched nothing" and "you have no
      // posts" — the first is a hint to retype, the second is not, and one
      // message for both sends people looking for a bug.
      return say(term ? 'No posts match that search.' : 'No tracked jobs yet.');
    case 'error':
      return say('Nothing to show.');
    case 'idle':
      return say('Nothing loaded yet — type to search.');
    default:
      return unhandled(state);
  }
}

/** Compile time: every PickerState has an arm above. Run time: never blank. */
function unhandled(state: never): PickerRegion {
  return say(`Nothing to show (${String(state)}).`);
}

/**
 * The two ways a click on a row can END WELL, and the sentence for each.
 *
 * CCEXT-93: every successful link used to clear the status line, so success
 * looked exactly like nothing. It usually passed because the tracked card
 * changed as a side effect; click the post the page was ALREADY linked to and
 * even that was gone — a working code path Doug accurately described as
 * "nothing happened". `already-linked` is that click, reported as the state it
 * found rather than re-written to the server as a no-op.
 */
export type LinkOutcome =
  | { kind: 'linked'; title: string }
  | { kind: 'already-linked'; title: string };

export function linkOutcomeText(outcome: LinkOutcome | null): string {
  if (!outcome) return '';
  switch (outcome.kind) {
    case 'linked':
      return `Linked to “${outcome.title}”.`;
    case 'already-linked':
      return `Already linked to “${outcome.title}” — nothing to change.`;
  }
}
