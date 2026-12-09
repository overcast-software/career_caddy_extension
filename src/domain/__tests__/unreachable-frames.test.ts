import { describe, it, expect } from 'vitest';
import {
  FORM_FRAME_MIN_HEIGHT,
  FORM_FRAME_MIN_WIDTH,
  NO_QUESTIONS_NOTE,
  formCandidates,
  isFormSized,
  scanNoteFor,
} from '../unreachable-frames.ts';
import type { UnreachableFrame } from '../../injected/grab-payload.ts';

function frame(over: Partial<UnreachableFrame> = {}): UnreachableFrame {
  return {
    host: 'ads.example',
    width: 300,
    height: 250,
    visible: true,
    fixed: false,
    ...over,
  };
}

// The IAB units a commercial job board actually carries, plus a 1×1 tracking
// pixel, a 0×0 beacon and a default YouTube embed. None of these may EVER earn
// the frame claim — each one did under the old `blocked > 0` test.
const AD_SLOTS: UnreachableFrame[] = [
  frame({ host: 'securepubads.g.doubleclick.net', width: 300, height: 250 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 336, height: 280 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 728, height: 90 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 970, height: 250 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 300, height: 600 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 300, height: 1050 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 160, height: 600 }),
  frame({ host: 'securepubads.g.doubleclick.net', width: 320, height: 50 }),
  frame({ host: 'www.facebook.com', width: 1, height: 1 }),
  frame({ host: 'www.google-analytics.com', width: 0, height: 0, visible: false }),
  frame({ host: 'www.youtube.com', width: 560, height: 315 }),
];

/** A Greenhouse board embedded in company.com/careers: a tall content column. */
const GREENHOUSE = frame({ host: 'boards.greenhouse.io', width: 760, height: 2400 });

describe('scanNoteFor', () => {
  it('says plainly that nothing was found when there are no unreadable frames', () => {
    expect(scanNoteFor([])).toBe(NO_QUESTIONS_NOTE);
  });

  it('NEVER blames a frame when the only unreadable frames are ad-sized — CCEXT-62, the bug', () => {
    // A job LISTING page with one ad slot and no form. The old code counted
    // the ad and told the user their form was inside a frame it could not
    // read. There was no form.
    expect(scanNoteFor(AD_SLOTS)).toBe(NO_QUESTIONS_NOTE);
    for (const ad of AD_SLOTS) expect(scanNoteFor([ad])).toBe(NO_QUESTIONS_NOTE);
  });

  it('names the host of one form-sized unreadable frame, so the user can check it', () => {
    const note = scanNoteFor([GREENHOUSE]);
    expect(note).toMatch(
      /^The form may be inside boards\.greenhouse\.io, which this extension can't read\./,
    );
    expect(note).toContain('copy it across');
  });

  it('names the form host and NOT the ad hosts when both are present', () => {
    const note = scanNoteFor([...AD_SLOTS, GREENHOUSE]);
    expect(note).toContain('boards.greenhouse.io');
    expect(note).not.toContain('doubleclick');
    expect(note).not.toContain('youtube');
  });

  it('names several candidates, largest first, each host once', () => {
    const video = frame({ host: 'www.youtube.com', width: 800, height: 450 });
    const twin = frame({ host: 'boards.greenhouse.io', width: 700, height: 1200 });
    const note = scanNoteFor([video, twin, GREENHOUSE]);
    expect(note).toContain('boards.greenhouse.io or www.youtube.com');
    expect(note.split('boards.greenhouse.io')).toHaveLength(2);
  });

  it('lists three with commas and a final "or"', () => {
    const note = scanNoteFor([
      frame({ host: 'a.example', width: 900, height: 900 }),
      frame({ host: 'b.example', width: 800, height: 800 }),
      frame({ host: 'c.example', width: 700, height: 700 }),
    ]);
    expect(note).toContain('a.example, b.example or c.example');
  });

  it('still makes the frame claim — unnamed — for a form-sized frame with no host', () => {
    // srcdoc / about:blank frames are opaque-origin: unreadable, and nothing
    // to name. "No questions" would still read as "you did it wrong".
    const note = scanNoteFor([frame({ host: '', width: 800, height: 1200 })]);
    expect(note).toContain('may be inside an embedded frame');
    expect(note).not.toBe(NO_QUESTIONS_NOTE);
  });

  it('prefers a named candidate over a bigger nameless one', () => {
    const nameless = frame({ host: '', width: 1000, height: 3000 });
    expect(scanNoteFor([nameless, GREENHOUSE])).toContain('boards.greenhouse.io');
  });
});

describe('isFormSized', () => {
  it('accepts a frame at exactly the thresholds', () => {
    expect(
      isFormSized(frame({ width: FORM_FRAME_MIN_WIDTH, height: FORM_FRAME_MIN_HEIGHT })),
    ).toBe(true);
  });

  it('refuses one pixel short on either side', () => {
    expect(isFormSized(frame({ width: FORM_FRAME_MIN_WIDTH - 1, height: 2000 }))).toBe(false);
    expect(isFormSized(frame({ width: 2000, height: FORM_FRAME_MIN_HEIGHT - 1 }))).toBe(false);
  });

  it('refuses a big frame that is not rendered', () => {
    // display:none, visibility:hidden, or parked at left:-9999px — a consent
    // manager waiting to show itself, or a lazy ad container.
    expect(isFormSized(frame({ width: 800, height: 1200, visible: false }))).toBe(false);
  });

  it('refuses a big frame pinned to the viewport — a chat widget or an overlay', () => {
    // An open Intercom is ~400×700 inside a position:fixed DIV. Nobody pins
    // an application form.
    expect(
      isFormSized(frame({ host: 'intercom-frame.example', width: 400, height: 700, fixed: true })),
    ).toBe(false);
  });

  it('clears every IAB unit on at least one side — why the constants are 400, not 300×200', () => {
    // The tall ads are narrow and the wide ads are short. 300×200 would have
    // admitted the half page, the billboard and the medium rectangle.
    for (const ad of AD_SLOTS) expect(isFormSized(ad)).toBe(false);
  });
});

describe('formCandidates', () => {
  it('orders by area, largest first', () => {
    const small = frame({ host: 'small.example', width: 500, height: 500 });
    const big = frame({ host: 'big.example', width: 900, height: 2000 });
    expect(formCandidates([small, big]).map((f) => f.host)).toEqual([
      'big.example',
      'small.example',
    ]);
  });

  it('does not mutate its input', () => {
    const input = [frame({ width: 500, height: 500 }), frame({ width: 900, height: 900 })];
    const copy = [...input];
    formCandidates(input);
    expect(input).toEqual(copy);
  });
});
