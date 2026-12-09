import { tracked } from '@glimmer/tracking';
import { searchPosts, setApplyUrl } from '../data/posts.ts';
import { wouldReplaceApplyUrl } from '../domain/job-post.ts';
import type { JobPost } from '../domain/job-post.ts';
import { isCurrentLink, linkOutcomeText, pickerRegion } from '../domain/link-picker.ts';
import type { LinkOutcome, PickerRegion, PickerState } from '../domain/link-picker.ts';
import { classifyUrl } from '../domain/url-policy.ts';
import { page } from './page.ts';
import { session } from './session.ts';
import { errorLog } from './errors.ts';
import { trackedPost } from './tracked.ts';

export type { PickerState } from '../domain/link-picker.ts';

/**
 * "Link this page to a job post I already have."
 *
 * For the case the by-link lookup cannot cover: you found the posting on the
 * company's own site, but your library has it from LinkedIn. Same job, two
 * URLs, and nothing automatic will connect them — so you point at it yourself.
 *
 * ---
 *
 * WHAT REACTIVITY DOES AND DOES NOT REMOVE — worth reading, because this is
 * the honest version of "Glimmer deletes your bookkeeping".
 *
 * The legacy had `linkJobRenderSeq`, bumped on every keystroke and re-checked
 * after every await, guarding a manual `replaceChildren`. Half of that job
 * genuinely disappears here: `{{#each this.results}}` means there is no
 * imperative render to arrive late, so the DOM can no longer be written by a
 * stale continuation.
 *
 * The other half does NOT disappear, and pretending otherwise would ship a
 * bug. Two in-flight *fetches* still race: type "goo", then "google", and if
 * the first response is slower it lands second and overwrites the results with
 * matches for a query the user has already moved past. Autotracking has no
 * opinion about which assignment is newer — it just renders the last one.
 *
 * So `ticket` survives, guarding the ASSIGNMENT rather than the RENDER. Same
 * technique, half the surface, and the remaining half is the half that was
 * always about data rather than DOM.
 */

/** A sentence has to be read — quick-copy-card's RESET_MS_EXPLAINED. */
const OUTCOME_MS = 2800;

class LinkPickerState {
  @tracked state: PickerState = 'idle';

  /**
   * Is the disclosure open? OWNED HERE, and the `<details>` follows it.
   *
   * CCEXT-103's screenshot: disclosure open, picker `idle`, region blank.
   * `idle` is set only by `reset()`, and `reset()` was called only from the
   * `toggle` handler's close branch — so the DOM and the state had been told
   * different things, and nothing on screen could say so. With `open` as
   * state, `reset()` closes the disclosure as a consequence and `setOpen(true)`
   * loads as a consequence; the two can no longer disagree for longer than one
   * render.
   */
  @tracked open = false;

  @tracked results: JobPost[] = [];
  /**
   * The term `results` were fetched FOR.
   *
   * Rows render only when this equals the live term, which makes "results
   * that do not match the box" structurally impossible rather than merely
   * unlikely. The ticket guard already stops a stale RESPONSE from being
   * assigned; this stops a stale ASSIGNMENT from being displayed — a
   * different failure, and the one actually seen: the box read "ticktok"
   * while the list still showed matches for "tick".
   */
  @tracked resultsQuery: string | null = null;

  /**
   * The search box's text, VERBATIM — spaces and all. `term` is what gets
   * searched.
   *
   * This used to hold the TRIMMED text, which is how the box could show words
   * the picker did not have (CCEXT-103). Glimmer writes `input.value` only when
   * the bound value CHANGES; a state that stores "roblox" for a box reading
   * "roblox " never changes on the keystroke that added the space, so never
   * writes, and from then on the two are free to drift. Storing exactly what
   * the box holds means every edit is a change, every change is a write, and
   * `reset()` setting this to '' empties the box the same way.
   */
  @tracked query = '';

  @tracked status = '';
  @tracked statusIsError = false;
  @tracked linkingId: string | null = null;

  /**
   * The post whose apply link a second click would replace. Not a boolean:
   * arming the confirm for one row must not arm it for every row, and the
   * legacy tracked exactly this as `pendingOverwriteId`.
   */
  @tracked pendingOverwriteId: string | null = null;

  /**
   * How the last click on a row ended well — and NOT part of `status`.
   *
   * CCEXT-93. `status` is cleared by every `load()`, which a debounce tick can
   * fire 250 ms after the click, so a confirmation written there could vanish
   * before it was read. This field is touched by `link()`, its own timer,
   * `disarm()` (the page changed — the sentence is about the old one) and
   * `reset()` (the disclosure closed). A search leaves it alone. Same shape as
   * quick-copy-card's `outcome`, for the same reason.
   */
  @tracked outcome: LinkOutcome | null = null;

  private ticket = 0;
  private debounceTimer: number | null = null;
  private outcomeTimer: number | null = null;

  /**
   * Can this page be linked to anything at all?
   *
   * The same predicate `link()` enforces, so the UI agrees with the behaviour
   * instead of offering an action guaranteed to refuse. On Career Caddy itself
   * there is nothing to link — the page IS the library — and the same is true
   * of `chrome://`, `file://` and private hosts.
   *
   * Hidden rather than disabled-with-a-reason: SendCard already says "You're
   * on Career Caddy itself" right above this, and repeating it in a second
   * card reads as two problems instead of one fact.
   */
  get canLink(): boolean {
    return classifyUrl(page.url).ok;
  }

  /** What actually gets searched: the box's text, trimmed. */
  get term(): string {
    return this.query.trim();
  }

  /**
   * The disclosure opened or closed.
   *
   * Opening loads rather than panel start: a user who never asks to link
   * never pays for the search. Closing resets, so reopening starts clean.
   */
  setOpen(open: boolean): void {
    if (open) {
      this.open = true;
      this.ensureLoaded();
    } else {
      this.reset();
    }
  }

  /**
   * Load, if nothing has been loaded. Idempotent, so it can be called from
   * every signal that the disclosure is in use — the toggle, a focus in the
   * search box — without any one of them being the single point of failure
   * the `toggle` event turned out to be (CCEXT-103).
   */
  ensureLoaded(): void {
    if (this.state === 'idle') void this.load();
  }

  /** Debounce, so typing "software engineer" is one search and not seventeen. */
  search(raw: string): void {
    this.query = raw;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.load(this.term);
    }, 250);
  }

  /** Enter: search now, not in 250 ms. Doug: "I pressed enter and saw nothing." */
  searchNow(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    void this.load(this.term);
  }

  async load(query = this.term): Promise<void> {
    const mine = ++this.ticket;

    // A new search invalidates an armed confirm. Otherwise the second click
    // that was meant for one post could land on a different post that happens
    // to occupy the same row after the list changes underneath it.
    this.pendingOverwriteId = null;
    this.status = '';

    if (!session.apiKey) {
      this.state = 'error';
      this.status = 'Not connected.';
      this.statusIsError = true;
      return;
    }

    this.state = 'loading';
    const posts = await searchPosts(session.apiKey, query);
    if (mine !== this.ticket) return; // superseded by a newer keystroke

    if (!posts) {
      this.state = 'error';
      this.status = "Couldn't load your posts — try again.";
      this.statusIsError = true;
      errorLog.record('link', this.status, page.host);
      return;
    }

    this.results = posts;
    this.resultsQuery = query;
    this.state = posts.length ? 'ready' : 'empty';
  }

  /**
   * Do the rows on screen actually answer the term in the box?
   *
   * False while a keystroke is outstanding — the debounce window, the fetch,
   * or anything that leaves the two out of step. Showing rows during that gap
   * is what made a search for "ticktok" display a Labcorp job matching an
   * earlier "tick": every individual step was correct, and the composition
   * still lied.
   */
  get resultsAreCurrent(): boolean {
    return this.resultsQuery === this.term;
  }

  /**
   * What the region under the search box shows. Decided in domain/ over the
   * whole state × term × freshness matrix, so the template has two branches
   * — rows, or a sentence — and no state can fall off the end of a chain.
   */
  get region(): PickerRegion {
    return pickerRegion(this.state, this.term, this.resultsAreCurrent);
  }

  /** True when a click on this row would need a second click to confirm. */
  needsConfirm(post: JobPost): boolean {
    return wouldReplaceApplyUrl(post, page.url) && this.pendingOverwriteId !== post.id;
  }

  /**
   * Is this page already this post's apply link?
   *
   * Reads `page.url` LIVE on every call — a method, not a value captured at
   * load time — so after a tab switch the badge moves to the right row (or
   * off every row) without a reload.
   */
  isCurrentLink(post: JobPost): boolean {
    return isCurrentLink(post, page.url);
  }

  get outcomeText(): string {
    return linkOutcomeText(this.outcome);
  }

  async link(post: JobPost): Promise<void> {
    const url = page.url;

    const verdict = classifyUrl(url);
    if (!verdict.ok) {
      this.status = verdict.message;
      this.statusIsError = true;
      return;
    }

    // The post this page is ALREADY linked to. Say so and stop: a PATCH that
    // writes the value already there is a round trip for nothing, and the
    // `adopt` behind it would write a stash entry for a decision nobody made.
    // The row stays a button — the offer to repoint stands — it just stops
    // pretending the click established something (CCEXT-93).
    if (this.isCurrentLink(post)) {
      this.pendingOverwriteId = null;
      this.status = '';
      this.statusIsError = false;
      this.settle({ kind: 'already-linked', title: post.title });
      return;
    }

    // Replacing an apply link that is already set and different takes two
    // clicks. The first one warns instead of silently clobbering it — this is
    // the only destructive thing the picker can do, and an apply URL is often
    // the only record of where an application actually went.
    if (this.needsConfirm(post)) {
      this.pendingOverwriteId = post.id;
      this.status = 'That post already has an apply link — click again to replace it.';
      this.statusIsError = true;
      return;
    }

    this.pendingOverwriteId = null;
    this.linkingId = post.id;
    this.status = 'Linking…';
    this.statusIsError = false;

    const ok = session.apiKey ? await setApplyUrl(session.apiKey, post.id, url) : false;
    this.linkingId = null;

    if (!ok) {
      // Honest: the server did not take it. The legacy said "linked on this
      // device only" because it still had a local stash to fall back on. This
      // rewrite has no such stash, so there is nothing to soften — the link
      // did not happen, and saying so is the whole point.
      this.status = "Couldn't save the apply link — nothing was linked.";
      this.statusIsError = true;
      errorLog.record('link', this.status, page.host);
      return;
    }

    this.status = '';
    const linked: JobPost = { ...post, applyUrl: url };

    // Reflect the change in the row itself, so the "linked to this page" badge
    // moves to it now rather than after the next search re-fetches the list.
    this.results = this.results.map((p) => (p.id === post.id ? linked : p));

    // And SAY it. Clearing the status here was the whole of CCEXT-93: success
    // produced nothing a person could see.
    this.settle({ kind: 'linked', title: post.title });

    // Adopt the post we just linked, so the panel immediately shows what it
    // knows about this page rather than making the user reload to see it.
    trackedPost.adopt(linked);
  }

  /** Show an outcome, then let it clear on the usual timer. */
  private settle(outcome: LinkOutcome): void {
    this.outcome = outcome;
    if (this.outcomeTimer !== null) window.clearTimeout(this.outcomeTimer);
    this.outcomeTimer = window.setTimeout(() => {
      this.outcome = null;
      this.outcomeTimer = null;
    }, OUTCOME_MS);
  }

  private clearOutcome(): void {
    if (this.outcomeTimer !== null) window.clearTimeout(this.outcomeTimer);
    this.outcomeTimer = null;
    this.outcome = null;
  }

  /**
   * Drop an armed overwrite-confirm without disturbing the results.
   *
   * Called on navigation. The outcome goes too: "Linked to X." was about the
   * page the user just left, and the picker is now describing a different one.
   */
  disarm(): void {
    this.pendingOverwriteId = null;
    if (this.statusIsError) this.status = '';
    this.clearOutcome();
  }

  reset(): void {
    this.ticket++;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    this.open = false;
    this.state = 'idle';
    this.results = [];
    this.resultsQuery = null;
    this.query = '';
    this.status = '';
    this.statusIsError = false;
    this.pendingOverwriteId = null;
    this.clearOutcome();
  }
}

export const linkPicker = new LinkPickerState();
