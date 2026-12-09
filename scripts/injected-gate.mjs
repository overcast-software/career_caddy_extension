#!/usr/bin/env node
// Prove that every injected function is still self-contained.
//
// `chrome.scripting.executeScript({func})` STRINGIFIES the function and
// evaluates it inside the user's page. The page has none of this project's
// modules, so a body that references anything from module scope — a Babel
// helper, a hoisted const, a shared regex, an import — throws a ReferenceError
// IN THE PAGE'S CONSOLE, which nobody is looking at. Frequently it just
// returns undefined and the feature quietly does nothing.
//
// The legacy extension is structurally immune because it has NO BUILD STEP.
// This one adds a bundler to code whose correctness depends on the absence of
// one, and the build layer has already silently changed semantics here once
// (esbuild applied TC39 decorators to .ts while .gts got legacy ones — blank
// panel, clean console). So this is checked mechanically rather than by
// discipline.
//
// Usage: node scripts/injected-gate.mjs <chrome|firefox>
//
// `freeIdentifiers` and `expectedInjectedNames` are exported for
// scripts/injected-gate.test.mjs, which pins the analysis to the probe cases
// that found CCEXT-85. The walk over dist/ only runs when this file is the
// script being executed.

import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

// Injected functions are named `ccXxx` by convention. The convention is not
// cosmetic: it is the only way to find them again in a MINIFIED bundle, which
// is the artifact we actually ship and therefore the only one worth checking.
//
// esbuild's keepNames does not preserve the identifier — it mangles the
// declaration to `function Tw(){…}` and appends a registration call
// `l(Tw, "ccGrabPayload")` carrying the original name as a STRING. So the
// gate reads that registration to map mangled -> original, then inspects the
// declaration.
//
// Free-identifier checking still works under mangling, and for a pleasing
// reason: real globals (`document`, `location`) are never renamed, while a
// module-scope reference IS — so a leak shows up as a short mangled name that
// cannot possibly be in PAGE_GLOBALS.
const INJECTED_NAME = /^cc[A-Z]/;

// Globals a page genuinely provides. Anything outside this list is either a
// bundler artefact or a module reference, and both are bugs here.
const PAGE_GLOBALS = new Set([
  'document', 'window', 'location', 'navigator', 'performance', 'console',
  'CSS', 'Node', 'Event', 'URL', 'URLSearchParams', 'Math', 'JSON', 'Date',
  'Object', 'Array', 'String', 'Number', 'Boolean', 'RegExp', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Promise', 'Error', 'TypeError', 'Infinity', 'NaN',
  'undefined', 'globalThis', 'parseInt', 'parseFloat', 'isNaN', 'setTimeout',
  'clearTimeout', 'getComputedStyle', 'MutationObserver',
  // The golfer painter's change detection (ccDecorateQuestions). All five are
  // page globals in both targets; they are listed because the gate's default
  // is refusal, not because they are unusual.
  //
  // ResizeObserver is the load-bearing one and the reason it is not enough to
  // copy keepassxc-browser: a <textarea> has a native resize grabber, and a
  // drag on it fires NO window resize and NO scroll. They have no
  // ResizeObserver anywhere because they only ever decorate <input>.
  //
  // CSSStyleSheet is constructed rather than declared as a <style> element
  // deliberately — adoptedStyleSheets is not subject to the page's style-src,
  // so a strict-CSP ATS cannot blank the marks (CCEXT-58).
  'requestAnimationFrame', 'cancelAnimationFrame',
  'ResizeObserver', 'IntersectionObserver', 'CSSStyleSheet',
  // ISOLATED-WORLD AMBIENT, and the only entry here that is not a page global.
  //
  // `executeScript({func})` runs in the extension's isolated world, which the
  // page cannot see but which DOES carry `chrome.runtime` — that is how
  // ccDecorateQuestions accepts a port from the panel. In the MAIN world there
  // is no `chrome`, so this allowance is only sound while nothing sets
  // `world: 'MAIN'`.
  //
  // scripts/layering-gate.mjs forbids that. Note the pairing is a CONVENTION,
  // not a construction: that gate reads `src/` and this one reads `dist/`, so
  // neither can enforce the other. If you ever add `world: 'MAIN'`, remove
  // this entry in the same commit.
  'chrome',
  'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement',
  'HTMLAnchorElement', 'HTMLLabelElement', 'Element', 'NodeList',
]);

async function* jsFiles(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* jsFiles(path);
    else if (entry.name.endsWith('.js')) yield path;
  }
}

/**
 * The injected entry points, read from the SOURCE, so the gate knows how many
 * functions it must find in the output. Without a target count, a `ccXxx`
 * the bundler emits in a shape the gate does not recognise is registered,
 * not found, and skipped without comment — and a `checked === 0` guard only
 * notices when ALL of them vanish, not one.
 *
 * Only `export function ccXxx` counts. An exported const/arrow is reported
 * separately so the caller can refuse it: keepNames wraps those as
 * `__name(() => …, "ccXxx")`, where the function is the registration's
 * ARGUMENT rather than a named declaration, so there is nothing for the
 * dist walk to find.
 */
export async function expectedInjectedNames(srcDir) {
  const names = new Set();
  const notDeclarations = [];
  for (const entry of (await readdir(srcDir)).sort()) {
    if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue;
    const text = await readFile(join(srcDir, entry), 'utf8');
    for (const m of text.matchAll(/^export\s+(?:async\s+)?function\s+(cc[A-Z]\w*)/gm)) names.add(m[1]);
    for (const m of text.matchAll(/^export\s+(?:const|let|var)\s+(cc[A-Z]\w*)/gm)) {
      notDeclarations.push(`${m[1]} (${entry})`);
    }
  }
  return { names, notDeclarations };
}

/**
 * Every identifier the function reads but does not itself bind — the names
 * that will be looked up in the PAGE's global scope after stringification.
 *
 * Scoping is lexical, not one flat set. Each function and block gets its own
 * scope, a reference resolves outward from the scope it occurs in, `var`
 * hoists to the nearest function body, and let/const/class/function stay in
 * their block. So `const f = (x) => x; return x;` leaks `x` — the arrow's
 * parameter does not reach the outer `x` — where a shared `bound` set would
 * have said everything was fine (CCEXT-85 §2). References are resolved after
 * the walk, so declaration order does not matter, which is what hoisting
 * needs.
 *
 * Default values are EXPRESSIONS and are walked as such: `function f(a = X)`
 * and `function f({x = X} = {})` both read X (CCEXT-85 §1). A default is
 * resolved from the parameter scope, so a `var X` in the body does not mask
 * it — matching the separate parameter environment the spec gives functions
 * with non-simple parameter lists.
 *
 * Positions that LOOK like identifiers but are not references are skipped
 * explicitly: non-computed member properties (`a.b`), non-computed object and
 * class member keys (`{b: 1}`, `class { b(){} }`), labels, `import.meta` and
 * `new.target`. Everything else that is an Identifier is a read, including
 * assignment targets — writing to a module binding is as much a leak as
 * reading one.
 */
export function freeIdentifiers(fnNode) {
  const refs = [];
  const scope = (parent, isFunctionBody = false) => ({ names: new Set(), parent, isFunctionBody });
  const functionBodyOf = (s) => {
    while (!s.isFunctionBody && s.parent) s = s.parent;
    return s;
  };
  const isBound = (name, s) => {
    for (; s; s = s.parent) if (s.names.has(name)) return true;
    return false;
  };

  // Binding positions: params, declarators, catch params. `into` is where the
  // names land (the function body for `var`); `from` is where the pattern's
  // default-value expressions resolve from.
  const declare = (pat, into, from) => {
    if (!pat) return;
    switch (pat.type) {
      case 'Identifier': into.names.add(pat.name); return;
      case 'ObjectPattern':
        for (const p of pat.properties) {
          if (p.type === 'RestElement') { declare(p.argument, into, from); continue; }
          if (p.computed) visit(p.key, from);
          declare(p.value, into, from);
        }
        return;
      case 'ArrayPattern': for (const e of pat.elements) declare(e, into, from); return;
      case 'AssignmentPattern': declare(pat.left, into, from); visit(pat.right, from); return;
      case 'RestElement': declare(pat.argument, into, from); return;
      default: visit(pat, from); // a MemberExpression target — a read, not a binding
    }
  };

  const fn = (node, outer) => {
    const params = scope(outer);
    // A named function EXPRESSION can see its own name. A declaration's name
    // lives in the enclosing scope and is bound by the caller.
    if (node.type === 'FunctionExpression' && node.id) params.names.add(node.id.name);
    for (const p of node.params) declare(p, params, params);
    const body = scope(params, true);
    if (node.body.type === 'BlockStatement') for (const s of node.body.body) visit(s, body);
    else visit(node.body, body); // arrow with an expression body
  };

  const cls = (node, outer) => {
    const inner = scope(outer);
    if (node.type === 'ClassExpression' && node.id) inner.names.add(node.id.name);
    visit(node.superClass, inner);
    for (const m of node.body.body) visit(m, inner);
  };

  const children = (node, s) => {
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) visit(c, s);
      else visit(child, s);
    }
  };

  const visit = (node, s) => {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'Identifier': refs.push([node.name, s]); return;
      case 'MetaProperty': return; // import.meta, new.target
      case 'LabeledStatement': visit(node.body, s); return;
      case 'BreakStatement':
      case 'ContinueStatement': return; // only a label, if anything
      case 'MemberExpression':
        visit(node.object, s);
        if (node.computed) visit(node.property, s);
        return;
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) visit(node.key, s);
        visit(node.value, s);
        return;
      case 'FunctionDeclaration': s.names.add(node.id.name); fn(node, s); return;
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': fn(node, s); return;
      case 'ClassDeclaration': s.names.add(node.id.name); cls(node, s); return;
      case 'ClassExpression': cls(node, s); return;
      case 'VariableDeclaration': {
        const into = node.kind === 'var' ? functionBodyOf(s) : s;
        for (const d of node.declarations) { declare(d.id, into, s); visit(d.init, s); }
        return;
      }
      case 'BlockStatement':
      case 'StaticBlock': {
        const inner = scope(s);
        for (const statement of node.body) visit(statement, inner);
        return;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': children(node, scope(s)); return;
      case 'SwitchStatement': {
        visit(node.discriminant, s);
        const inner = scope(s);
        for (const c of node.cases) children(c, inner);
        return;
      }
      case 'CatchClause': {
        const inner = scope(s);
        declare(node.param, inner, inner);
        visit(node.body, inner);
        return;
      }
      default: children(node, s);
    }
  };

  // The function's own name IS bound at injection time — executeScript
  // stringifies it and evaluates the text as a named function expression —
  // so a self-recursive call is not a leak.
  const root = scope(null);
  if (fnNode.id) root.names.add(fnNode.id.name);
  fn(fnNode, root);

  const free = new Set();
  for (const [name, s] of refs) if (!isBound(name, s)) free.add(name);
  return [...free];
}

async function main() {
  const target = process.argv[2] || 'chrome';
  const repo = join(import.meta.dirname, '..');
  const dir = join(repo, 'dist', target);

  const { names: expected, notDeclarations } = await expectedInjectedNames(join(repo, 'src', 'injected'));
  let failed = false;

  if (notDeclarations.length) {
    failed = true;
    console.error(
      `✗ exported as a const/arrow, not a function declaration: ${notDeclarations.join(', ')}\n` +
        '  keepNames wraps an arrow as `__name(() => …, "ccXxx")` — the function is the\n' +
        '  registration\'s argument, not a named declaration, so the gate cannot find it\n' +
        '  in the minified output. Write `export function ccXxx(…)`.',
    );
  }
  if (expected.size === 0) {
    console.error('✗ injected-gate found no `export function ccXxx` in src/injected — the naming convention broke, so this gate would be checking nothing.');
    process.exit(1);
  }

  // original name -> how many declarations were analysed under it
  const found = new Map();

  for await (const file of jsFiles(dir)) {
    const source = await readFile(file, 'utf8');
    let ast;
    try {
      ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch (error) {
      console.error(`✗ ${file}: could not parse — ${error.message}`);
      failed = true;
      continue;
    }

    // Pass 1: every function declaration/expression, by whatever name it has.
    const byName = new Map();
    // Pass 1b: keepNames registrations — `helper(Mangled, "ccOriginal")`.
    // Only for the names we are looking for: the bundle is full of
    // `"ccApiKey"`-style STORAGE KEYS that share the prefix, and a two-arg
    // call carrying one of those would otherwise register a function that
    // does not exist.
    const registered = new Map();

    const collect = (node) => {
      if (!node || typeof node.type !== 'string') return;
      if (
        (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
        node.id?.name
      ) {
        byName.set(node.id.name, node);
      }
      if (
        node.type === 'CallExpression' &&
        node.arguments?.length === 2 &&
        node.arguments[0]?.type === 'Identifier' &&
        node.arguments[1]?.type === 'Literal' &&
        expected.has(node.arguments[1].value)
      ) {
        registered.set(node.arguments[0].name, node.arguments[1].value);
      }
      for (const key of Object.keys(node)) {
        if (key === 'type') continue;
        const child = node[key];
        if (Array.isArray(child)) child.forEach(collect);
        else if (child && typeof child.type === 'string') collect(child);
      }
    };
    collect(ast);

    // Pass 2: anything named ccXxx outright, plus anything registered as one.
    const targets = new Map();
    for (const [name, node] of byName) {
      if (INJECTED_NAME.test(name)) targets.set(name, node);
    }
    for (const [mangled, original] of registered) {
      const node = byName.get(mangled);
      if (!node) {
        // Registered but not declared as a function: emitted as an arrow, or
        // assigned to a member, or something newer. Whatever it is, the gate
        // cannot inspect what it cannot find, and "not inspected" must not
        // read as "clean".
        failed = true;
        console.error(
          `✗ ${original} (${file}) is registered as \`${mangled}\` but no function declaration ` +
            'or expression by that name exists — the bundler emitted it in a shape this gate ' +
            'does not recognise (an arrow?), so it was NOT checked.',
        );
        continue;
      }
      targets.set(original, node);
    }

    for (const [name, node] of targets) {
      found.set(name, (found.get(name) ?? 0) + 1);
      const leaks = freeIdentifiers(node).filter((id) => !PAGE_GLOBALS.has(id));
      if (leaks.length) {
        failed = true;
        console.error(`✗ ${name} (${file}) references module scope: ${leaks.join(', ')}`);
      }
    }
  }

  // Every entry point in the source must have been found in the output, and
  // nothing cc-named may turn up that the source does not account for.
  const missing = [...expected].filter((name) => !found.has(name));
  const unexpected = [...found.keys()].filter((name) => !expected.has(name));
  if (missing.length) {
    failed = true;
    console.error(
      `✗ injected-gate (${target}): ${missing.length} of ${expected.size} injected fns not found in dist: ${missing.join(', ')}\n` +
        '  Not found means not checked. Either the declaration is no longer a plain\n' +
        '  `function` the walk can see, or its keepNames registration `__name(fn, "ccXxx")`\n' +
        '  is gone — in both cases the gate can no longer vouch for it.',
    );
  }
  if (unexpected.length) {
    failed = true;
    console.error(
      `✗ injected-gate (${target}): cc* functions in dist with no \`export function\` in src/injected: ${unexpected.join(', ')}\n` +
        '  Injected functions live in src/injected so the gate can count them.',
    );
  }

  if (failed) {
    console.error(
      '\nAn injected function is not self-contained (or could not be checked). When\n' +
        'executeScript stringifies it, the page will have no such binding — you get a\n' +
        'ReferenceError in the PAGE console, or a silent undefined result.\n' +
        'Pass the value through `args` instead of closing over it.',
    );
    process.exit(1);
  }

  console.log(`✓ injected-gate (${target}): ${found.size}/${expected.size} injected fns found, all self-contained`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
