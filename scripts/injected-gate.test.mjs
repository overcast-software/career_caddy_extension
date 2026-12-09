// Pins scripts/injected-gate.mjs to the probe cases that found CCEXT-85.
//
// The gate is the only thing between a module-scope reference and a silent
// no-op in a stranger's browser, so its analysis gets the same treatment as
// domain/ code: a test that runs with no environment at all. The first eight
// cases are the ticket's; the rest guard the scope model that replaced the
// flat `bound` set.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'acorn';
import { describe, expect, it } from 'vitest';
import { expectedInjectedNames, freeIdentifiers } from './injected-gate.mjs';

const free = (source) => {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const fn = ast.body.find((n) => n.type === 'FunctionDeclaration');
  return freeIdentifiers(fn).sort();
};

describe('freeIdentifiers', () => {
  it.each([
    // CCEXT-85's eight probes. `LEAKED` stands for any module-scope name.
    ['plain module ref (control)', 'function ccA(){ return LEAKED; }', ['LEAKED']],
    ['object shorthand property', 'function ccB(){ return { LEAKED }; }', ['LEAKED']],
    ['computed member key', 'function ccC(o){ return o[LEAKED]; }', ['LEAKED']],
    ['module ref inside an object-literal method', 'function ccD(){ return { m(){ return LEAKED; } }; }', ['LEAKED']],
    ['default parameter value', 'function ccE(a = LEAKED){ return a; }', ['LEAKED']],
    ['destructuring default in params', 'function ccF({x = LEAKED} = {}){ return x; }', ['LEAKED']],
    ['name masked by a nested binding', 'function ccG(){ const f = (LEAKED) => LEAKED; return f(1) + LEAKED; }', ['LEAKED']],
    ['class method key is not a reference', 'function ccH(){ class K { document(){ return 1; } } return new K().document(); }', []],
    // Scope model.
    ['class method with a non-global name is not a false positive', 'function ccI(){ class K { helper(){ return 1; } } return new K().helper(); }', []],
    ['var hoists out of a block, let does not', 'function ccJ(){ if (document) { var y = 1; let z = 2; } return y + z; }', ['document', 'z']],
    ['default resolves in the parameter scope, not the body', 'function ccK(a, b = a, c = LEAKED){ var LEAKED = 1; return [a, b, c, LEAKED]; }', ['LEAKED']],
    ['self-recursion is not a leak', 'function ccL(n){ return n ? ccL(n - 1) : 0; }', []],
    ['catch param, for-let and nested function declaration are bound', 'function ccM(xs){ try { for (let i = 0; i < xs.length; i++) inner(xs[i]); } catch (e) { return e; } function inner(v){ return v; } }', []],
    ['destructured declarator with computed key and defaults', 'function ccN(o){ const { [KEY]: a = DEF, ...rest } = o; return [a, rest]; }', ['DEF', 'KEY']],
    ['assignment to a module binding is a leak', 'function ccO(){ LEAKED = 1; LEAKED++; }', ['LEAKED']],
    ['labels and non-computed member access are not references', 'function ccP(o){ outer: for (;;) { if (o.LEAKED) break outer; } return o?.a.b; }', []],
    ['named function expression sees its own name; block function is block-scoped', 'function ccQ(){ const f = function g(){ return g; }; { function h(){} } return [f, h]; }', ['h']],
  ])('%s', (_label, source, expected) => {
    expect(free(source)).toEqual(expected);
  });
});

describe('expectedInjectedNames', () => {
  it('counts exported function declarations and reports exported arrows separately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cc-injected-'));
    try {
      await writeFile(
        join(dir, 'a.ts'),
        'export function ccA(): void {}\nexport async function ccB<T>(x: T) {}\nfunction ccNotExported() {}\nexport const ccC = () => 1;\nexport function helper() {}\n',
      );
      await writeFile(join(dir, 'types.d.ts'), 'export function ccGhost(): void;\n');
      const { names, notDeclarations } = await expectedInjectedNames(dir);
      expect([...names].sort()).toEqual(['ccA', 'ccB']);
      expect(notDeclarations).toEqual(['ccC (a.ts)']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
