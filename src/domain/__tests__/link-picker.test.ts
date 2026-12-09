import { describe, it, expect } from 'vitest';
import { isCurrentLink, linkOutcomeText, pickerRegion } from '../link-picker.ts';
import type { PickerState } from '../link-picker.ts';
import { toJobPost, wouldReplaceApplyUrl } from '../job-post.ts';

const PAGE = 'https://acme.com/careers/42';
const post = (applyUrl: string | null) =>
  toJobPost({
    id: '1',
    type: 'job-post',
    attributes: { title: 'Staff SRE', apply_url: applyUrl },
  });

describe('isCurrentLink', () => {
  it('is true when this page IS the apply link', () => {
    expect(isCurrentLink(post(PAGE), PAGE)).toBe(true);
  });

  it('is false for a post with no apply link — fresh, not linked', () => {
    expect(isCurrentLink(post(null), PAGE)).toBe(false);
    expect(isCurrentLink(post(''), PAGE)).toBe(false);
  });

  it('is false when the apply link is a DIFFERENT page', () => {
    expect(isCurrentLink(post('https://other.com/apply'), PAGE)).toBe(false);
  });

  it('compares against whatever URL it is handed — the caller owns liveness', () => {
    // After a tab switch the same post is "current" for one page and not the
    // other. A predicate that captured the URL could not say both.
    const p = post(PAGE);
    expect(isCurrentLink(p, PAGE)).toBe(true);
    expect(isCurrentLink(p, 'https://acme.com/careers/43')).toBe(false);
  });

  it('partitions the three relationship states with wouldReplaceApplyUrl', () => {
    // CCEXT-93's table. A post WITH an apply link is exactly one of
    // current / would-be-replaced; a post without one is neither. The UI
    // used to draw "current" and "neither" identically.
    for (const url of [PAGE, 'https://other.com/apply']) {
      const p = post(url);
      expect(isCurrentLink(p, PAGE)).not.toBe(wouldReplaceApplyUrl(p, PAGE));
    }
    expect(isCurrentLink(post(null), PAGE)).toBe(false);
    expect(wouldReplaceApplyUrl(post(null), PAGE)).toBe(false);
  });
});

describe('pickerRegion', () => {
  const STATES: PickerState[] = ['idle', 'loading', 'ready', 'empty', 'error'];

  it('never renders a blank region, for any state × term × freshness', () => {
    // The CCEXT-103 acceptance line, as a test. The old template handled
    // three of five states and drew the other two as nothing.
    const blank: string[] = [];
    for (const state of STATES) {
      for (const term of ['', 'roblox']) {
        for (const current of [true, false]) {
          const r = pickerRegion(state, term, current);
          if (!r.rows && r.message.trim() === '') blank.push(`${state}/${term}/${current}`);
          if (r.rows && r.message !== '') blank.push(`rows+message ${state}/${term}/${current}`);
        }
      }
    }
    expect(blank).toEqual([]);
  });

  it('shows rows only for ready results that answer the term in the box', () => {
    expect(pickerRegion('ready', 'x', true).rows).toBe(true);
    expect(pickerRegion('ready', '', true).rows).toBe(true);
    for (const state of STATES.filter((s) => s !== 'ready')) {
      expect(pickerRegion(state, 'x', true).rows, state).toBe(false);
    }
  });

  it('says Searching… while a keystroke is outstanding — in ready AND empty', () => {
    // The asymmetry the ticket flagged: stale ROWS were hidden behind
    // Searching…, a stale NO-MATCH message was not, so one more character
    // after a miss left "No posts match" describing the previous query.
    expect(pickerRegion('loading', 'x', false).message).toBe('Searching…');
    expect(pickerRegion('loading', 'x', true).message).toBe('Searching…');
    expect(pickerRegion('ready', 'x', false).message).toBe('Searching…');
    expect(pickerRegion('empty', 'x', false).message).toBe('Searching…');
  });

  it('tells a no-match search apart from an empty library', () => {
    expect(pickerRegion('empty', 'roblox', true).message).toBe('No posts match that search.');
    expect(pickerRegion('empty', '', true).message).toBe('No tracked jobs yet.');
  });

  it('says something for error and idle — the two states the old chain dropped', () => {
    expect(pickerRegion('error', '', true).message).toBe('Nothing to show.');
    expect(pickerRegion('error', 'x', false).message).toBe('Nothing to show.');
    // idle should be unreachable while the disclosure is open; if it is
    // reached anyway, the way out is named rather than left to guesswork.
    expect(pickerRegion('idle', 'roblox', false).message).toMatch(/type to search/);
  });
});

describe('linkOutcomeText', () => {
  it('names the post on success, so a link that changed nothing visible still says so', () => {
    expect(linkOutcomeText({ kind: 'linked', title: 'Staff SRE' })).toBe('Linked to “Staff SRE”.');
  });

  it('reports an already-linked row as the existing state, not as an action taken', () => {
    expect(linkOutcomeText({ kind: 'already-linked', title: 'Staff SRE' })).toBe(
      'Already linked to “Staff SRE” — nothing to change.',
    );
  });

  it('is empty with no outcome, so the line can hide', () => {
    expect(linkOutcomeText(null)).toBe('');
  });
});
