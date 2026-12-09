import Component from '@glimmer/component';
import { on } from '@ember/modifier';
import { linkPicker } from '../state/link-picker.ts';
import { trackedPost } from '../state/tracked.ts';
import type { JobPost } from '../domain/job-post.ts';

/**
 * "This page belongs to a post I already have."
 *
 * The escape hatch for when automatic matching cannot work: you are on the
 * company's own careers site, but your library has the same job from LinkedIn.
 * Two URLs, one job, and nothing but you can tell them apart.
 *
 * Note what is NOT here compared with the legacy: no `replaceChildren`, no
 * `linkJobEmptyRow` DOM factory, no manual re-render on toggle. `{{#each}}`
 * over a `@tracked` array covers all three. The sequence guard that survived
 * lives in state/link-picker.ts with a comment about why — it guards the fetch
 * race, which reactivity has nothing to say about.
 *
 * ── THE DOM FOLLOWS THE STATE, NOT THE OTHER WAY ROUND (CCEXT-103) ─────────
 *
 * Two things on this card used to be owned by the DOM and merely observed by
 * the state: whether the disclosure was open (read off `<details>` in the
 * toggle handler, the handler being the ONLY thing that ever loaded) and what
 * the search box said (the state kept a trimmed copy). A screenshot caught
 * both lying at once — disclosure open, box reading "roblox", picker `idle`
 * with its region blank. Now `picker.open` drives the `open` attribute,
 * `picker.query` is the box's text verbatim, and a load is kicked by every
 * signal that the picker is in use rather than by one event.
 */
export default class LinkCard extends Component {
  get picker(): typeof linkPicker {
    return linkPicker;
  }

  get tracked(): typeof trackedPost {
    return trackedPost;
  }

  /**
   * The page is already in the library, so this picker would REPOINT an
   * existing link rather than create one.
   *
   * Demoted with a caption, not hidden. Hiding a card because the app thinks
   * it already has the answer is the mistake Send made — "I should have been
   * granted an opportunity to use ext sender" — and the app's answer is
   * exactly what a user reaches for this to correct.
   */
  get alreadyKnown(): boolean {
    return trackedPost.isKnown;
  }

  /** Untrimmed, deliberately — the state holds what the box holds. */
  onInput = (event: Event): void => {
    linkPicker.search((event.target as HTMLInputElement).value);
  };

  /** Enter searches now instead of after the debounce. */
  onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    linkPicker.searchNow();
  };

  /**
   * A cursor in the search box proves the disclosure is open — the box is
   * not reachable otherwise — so if the picker has not loaded by now, the
   * toggle did not do its job and this does it instead.
   */
  onFocus = (): void => {
    linkPicker.ensureLoaded();
  };

  onToggle = (event: Event): void => {
    linkPicker.setOpen((event.target as HTMLDetailsElement).open);
  };

  link = (post: JobPost): void => {
    void linkPicker.link(post);
  };

  <template>
    {{#if this.picker.canLink}}
    <details class="lp" open={{this.picker.open}} {{on "toggle" this.onToggle}}>
      <summary class="lp__summary">
        {{#if this.alreadyKnown}}
          Link this page to a different job post
        {{else}}
          Link this page to a job post
        {{/if}}
      </summary>

      {{#if this.alreadyKnown}}
        <p class="lp__note">
          This page is already linked to
          “{{this.tracked.post.title}}”. Picking another post repoints it.
        </p>
      {{/if}}

      <input
        type="search"
        class="lp__search"
        placeholder="Search your posts…"
        value={{this.picker.query}}
        {{on "input" this.onInput}}
        {{on "keydown" this.onKeydown}}
        {{on "focus" this.onFocus}}
      />

      {{#if this.picker.status}}
        <p class="lp__status {{errorClass this.picker.statusIsError}}">
          {{this.picker.status}}
        </p>
      {{/if}}

      {{#if this.picker.outcomeText}}
        {{!-- Its own line, not the status line: a search clears status on every
            debounce tick, and a confirmation that can vanish 250 ms after the
            click is the silence CCEXT-93 was filed about. --}}
        <p class="lp__status is-ok">{{this.picker.outcomeText}}</p>
      {{/if}}

      {{#if this.picker.region.rows}}
        <ul class="lp__list">
          {{#each this.picker.results key="id" as |post|}}
            <li class="lp__row">
              <button
                type="button"
                class="lp__pick {{confirmClass (this.picker.needsConfirm post)}} {{currentClass (this.picker.isCurrentLink post)}}"
                aria-current={{if (this.picker.isCurrentLink post) "true"}}
                disabled={{isLinking this.picker.linkingId post.id}}
                {{on "click" (pick this.link post)}}
              >
                <span class="lp__title">{{post.title}}</span>
                {{#if post.company}}
                  <span class="lp__company">{{post.company}}</span>
                {{/if}}
                {{#if (this.picker.isCurrentLink post)}}
                  {{!-- The three relationship states a row can be in, each with
                      its own words. "Current" and "no link" used to render
                      identically and mean opposite things. --}}
                  <span class="lp__current">linked to this page</span>
                {{else if (this.picker.needsConfirm post)}}
                  <span class="lp__warn">has an apply link — click twice</span>
                {{/if}}
              </button>
            </li>
          {{/each}}
        </ul>
      {{else}}
        {{!-- Two branches, both terminal. Which sentence — Searching…, no match,
            empty library, error, idle — is decided in domain/link-picker.ts
            over the whole matrix, so no PickerState can render blank here. --}}
        <p class="lp__empty">{{this.picker.region.message}}</p>
      {{/if}}
    </details>
    {{/if}}
  </template>
}

function errorClass(isError: boolean): string {
  return isError ? 'is-err' : '';
}

function confirmClass(needsConfirm: boolean): string {
  return needsConfirm ? 'lp__pick--confirm' : '';
}

function currentClass(isCurrent: boolean): string {
  return isCurrent ? 'lp__pick--current' : '';
}

function isLinking(linkingId: string | null, id: string): boolean {
  return linkingId === id;
}

/**
 * Bind a post to the click handler — a plain function returning a closure,
 * which is all `{{fn}}` does.
 *
 * `{{fn}}` may well work here; it BUILDS fine, and it is a compiler keyword
 * rather than an owner-resolved helper, so it probably does not need the
 * container. But "builds fine" is worth nothing in this codebase: yielded
 * contextual components also built fine and then threw
 * `Cannot read properties of null (reading 'manager')` at render, under this
 * same owner-less `renderComponent`. A render-time failure here blanks the
 * panel with a clean console — the single most expensive failure mode this
 * project has, and one no gate catches.
 *
 * So this stays a closure until something actually exercises `{{fn}}` in a
 * browser. Cheap to keep, cheap to delete once we know.
 */
function pick(fn: (post: JobPost) => void, post: JobPost): () => void {
  return () => fn(post);
}
