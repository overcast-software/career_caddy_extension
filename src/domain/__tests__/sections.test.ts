import { describe, it, expect } from 'vitest';
import {
  carryPlace,
  resolveActiveId,
  resolveOpenId,
  tabLabel,
  toggleOpen,
  visibleSections,
} from '../sections.ts';
import type { OpenId, Place, SectionSpec } from '../sections.ts';

const ALL: SectionSpec[] = [
  { id: 'page', title: 'This page', short: 'Page' },
  { id: 'applications', title: 'Applications', short: 'Apply' },
  { id: 'answers', title: 'Answer desk', short: 'Answers' },
  { id: 'diagnostics', title: 'Diagnostics', short: 'Debug', staffOnly: true },
];

describe('visibleSections', () => {
  it('hides a staff-only section from a normal user', () => {
    // The whole reason this exists: three tabs fit, four wrap.
    expect(visibleSections(ALL, false).map((s) => s.id)).toEqual([
      'page',
      'applications',
      'answers',
    ]);
  });

  it('shows everything to staff', () => {
    expect(visibleSections(ALL, true)).toHaveLength(4);
  });

  it('leaves an unmarked section alone regardless of staff', () => {
    const open: SectionSpec[] = [{ id: 'page', title: 'This page' }];
    expect(visibleSections(open, false)).toHaveLength(1);
    expect(visibleSections(open, true)).toHaveLength(1);
  });
});

describe('resolveActiveId', () => {
  it('keeps an active id that is on screen', () => {
    expect(resolveActiveId(ALL, 'answers')).toBe('answers');
  });

  it('FALLS BACK when the persisted tab is no longer rendered', () => {
    // The failure this prevents is invisible: activeId survives in
    // chrome.storage.local, staff is lost, and every remaining section
    // correctly answers "not me" — so the panel comes up BLANK with nothing
    // logged anywhere. Reproducing it by hand means revoking staff on a live
    // profile, which is exactly why it is tested here instead.
    expect(resolveActiveId(visibleSections(ALL, false), 'diagnostics')).toBe('page');
  });

  it('falls back for an id that never existed', () => {
    expect(resolveActiveId(ALL, 'nonsense')).toBe('page');
  });

  it('returns empty for no sections rather than throwing', () => {
    // A sectionless panel is a bug elsewhere; crashing the render is a worse
    // way to report it than showing nothing.
    expect(resolveActiveId([], 'page')).toBe('');
  });
});

describe('tabLabel', () => {
  it('prefers the short form, which is why the strip stops wrapping', () => {
    expect(tabLabel({ id: 'answers', title: 'Answer desk', short: 'Answers' })).toBe(
      'Answers',
    );
  });

  it('falls back to the full title when no short form is given', () => {
    // The accordion has the panel's full width and wants the long name, so a
    // section is allowed to carry only one label.
    expect(tabLabel({ id: 'page', title: 'This page' })).toBe('This page');
  });
});

describe('toggleOpen — one open, not a disclosure set (CCEXT-104)', () => {
  it('open A then B leaves ONLY B open', () => {
    // Doug: "accordion ... doesn't collapse the already open section. it just
    // gets bigger and noisier." The Set version would have had both.
    const afterA = toggleOpen(null, 'page');
    const afterB = toggleOpen(afterA, 'answers');
    expect(afterA).toBe('page');
    expect(afterB).toBe('answers');
  });

  it('clicking the open section collapses it, leaving none open', () => {
    // Allowed on purpose: the headers carry live summaries, so four collapsed
    // headers still describe the page.
    expect(toggleOpen('answers', 'answers')).toBeNull();
  });

  it('opening from all-collapsed opens just that one', () => {
    expect(toggleOpen(null, 'applications')).toBe('applications');
  });

  it('a long click sequence ends with at most the last-opened section', () => {
    let open: OpenId = 'page';
    for (const id of ['applications', 'answers', 'diagnostics', 'page']) {
      open = toggleOpen(open, id);
      expect(open).toBe(id);
    }
  });
});

describe('carryPlace — the layout switch keeps your place', () => {
  it('accordion → tabs → accordion lands on the same section', () => {
    const start: Place = { activeId: 'page', openId: 'answers' };
    const tabs = carryPlace('tabs', start);
    expect(tabs.activeId).toBe('answers');
    const back = carryPlace('accordion', tabs);
    expect(back.openId).toBe('answers');
  });

  it('tabs → accordion → tabs lands on the same section', () => {
    const start: Place = { activeId: 'applications', openId: null };
    const accordion = carryPlace('accordion', start);
    expect(accordion.openId).toBe('applications');
    const back = carryPlace('tabs', accordion);
    expect(back.activeId).toBe('applications');
  });

  it('switching to tabs with nothing open keeps the previous active tab', () => {
    // Tabs cannot show nothing, so "none open" has to land somewhere, and
    // the last tab you were on is the least surprising somewhere.
    const tabs = carryPlace('tabs', { activeId: 'applications', openId: null });
    expect(tabs.activeId).toBe('applications');
  });
});

describe('resolveOpenId — a multi-id set resolves to exactly one', () => {
  it('picks the FIRST in section order, regardless of insertion order', () => {
    // The pre-CCEXT-104 shape: several open, in whatever order they were
    // clicked. Section order is the only ordering both ends agree on.
    expect(resolveOpenId(ALL, new Set(['answers', 'page', 'applications']))).toBe('page');
    expect(resolveOpenId(ALL, ['answers', 'applications'])).toBe('applications');
  });

  it('is a no-op on a single id that is on screen', () => {
    expect(resolveOpenId(ALL, ['answers'])).toBe('answers');
  });

  it('skips an id for a section this user cannot see', () => {
    expect(resolveOpenId(visibleSections(ALL, false), ['diagnostics', 'answers'])).toBe(
      'answers',
    );
  });

  it('returns null — all collapsed — when nothing in the set is on screen', () => {
    expect(resolveOpenId(ALL, [])).toBeNull();
    expect(resolveOpenId(visibleSections(ALL, false), ['diagnostics'])).toBeNull();
  });
});
