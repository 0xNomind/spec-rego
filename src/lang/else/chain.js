// What an `else` chain gives and where each of its branches stands (OPA v1/topdown/eval.go evalValue and
// evalFunc.eval, v1/topdown/conflicts.go). A definition's branches are tried in order, the next only when the one
// before gave nothing; every value is held against the first one found, and a value that differs is the conflict
// error. Its listing, found by running the definitions again, names the first value and each definition's first
// differing one with the branch that gave it, in source order: an `else` branch by its own line.

import { CODES, RegoError, regoError } from '../../core/errors.js';
import { evalBody, evaluate } from '../../core/eval.js';
import { textOf } from '../../core/text.js';
import { equal } from '../../core/value.js';

/** The most values a conflict lists; past them it ends with `...`. */
const LISTED = 10;
/** The most characters of a value a conflict quotes. */
const QUOTED = 80;

/** The definition `rule` and each `else` branch after it, in order. */
export function* branches(rule) {
  for (let branch = rule; branch !== null && branch !== undefined; branch = branch.else) yield branch;
}

/** The values the head of `branch` takes under each env its body gives from `env` (`true` for a head with none). */
export function* headValues(branch, env) {
  for (const solution of evalBody(branch.body, env)) {
    if (branch.value === null) yield true;
    else for (const pair of evaluate(branch.value, solution)) yield pair[0];
  }
}

// The places of a program's rules: a module's text is read once, rule after rule, for the offset of each branch;
// a definition keeps its own line and an `else` branch is that many lines below it.
const places = new WeakMap();

function placesIn(modules) {
  const found = new Map();
  modules.forEach((module) => {
    const { text } = module;
    let from = 0;
    for (const rule of module.rules) {
      const start = text.indexOf(rule.text, from);
      if (start < 0) continue;
      let end = start + rule.text.length;
      found.set(rule, { line: rule.line, at: start });
      for (const branch of branches(rule.else)) {
        const at = text.indexOf(branch.text, end);
        if (at < 0) break;
        found.set(branch, { line: rule.line + text.slice(start, at).split('\n').length - 1, at });
        end = at + branch.text.length;
      }
      from = end;
    }
  });
  return found;
}

function placeOf(program, branch) {
  if (!places.has(program)) places.set(program, placesIn(program.modules));
  return places.get(program).get(branch) ?? { line: branch.line ?? 0, at: 0 };
}

// A value as a conflict quotes it (OPA's frameText): its text with each run of spaces made one, cut short.
function quote(value) {
  const runes = [...textOf(value).replace(/ {2,}/g, ' ').trim()];
  return runes.length > QUOTED ? `${runes.slice(0, QUOTED).join('')}...` : runes.join('');
}

function listing(program, what, listed, more) {
  const at = (branch) => ({ branch, file: `module-${branch.module}.rego`, ...placeOf(program, branch) });
  const rows = listed.map(({ value, branch }) => ({ value, ...at(branch) }));
  rows.sort((a, b) => (a.file === b.file ? a.line - b.line || a.at - b.at : (a.file < b.file ? -1 : 1)));
  const lines = rows.map((row) => `\n  ${quote(row.value)} at ${row.file}:${row.line}`).join('');
  return regoError(CODES.evalConflict, `${what}:${lines}${more ? '\n  ...' : ''}`);
}

// The values to list, found again as the evaluation found them: the first value, then each definition's first
// value that differs from it. A builtin's error on the way is set aside for nobody; any other error ends the search.
function collect(ctx, rules, valuesOf) {
  const listed = [];
  const kept = ctx.builtinErrors.length;
  try {
    for (const rule of rules) {
      for (const branch of branches(rule)) {
        const gave = listFrom(valuesOf(branch), branch, listed);
        if (gave === 'more') return { listed, more: true };
        if (gave) break;
      }
    }
  } catch (err) {
    if (!(err instanceof RegoError)) throw err;
  } finally {
    ctx.builtinErrors.length = kept;
  }
  return { listed, more: false };
}

// Adds the values of one branch to `listed`: true when it gave any, 'more' when the listing is full.
function listFrom(values, branch, listed) {
  let gave = false;
  for (const value of values) {
    gave = true;
    if (listed.length > 0 && equal(value, listed[0].value)) continue;
    if (listed.length === LISTED) return 'more';
    listed.push({ value, branch });
    if (listed.length > 1) break;
  }
  return gave;
}

/**
 * The conflict error of the definitions `rules` under `ctx`: `what` names the document ("rule data.p produced
 * conflicting values"), `valuesOf(branch)` iterates the values of one branch. With fewer than two values found
 * again, it is `what` alone.
 */
export function conflictError(ctx, what, rules, valuesOf) {
  const { listed, more } = collect(ctx, rules, valuesOf);
  return listed.length < 2 ? regoError(CODES.evalConflict, what) : listing(ctx.program, what, listed, more);
}

/**
 * The one value of the definitions `rules` with their chains, as OPA's evaluation finds it: undefined when no
 * branch gives any, the conflict error when two values differ.
 */
export function agreed(ctx, what, rules, valuesOf) {
  let first;
  for (const rule of rules) {
    for (const branch of branches(rule)) {
      let gave = false;
      for (const value of valuesOf(branch)) {
        gave = true;
        if (first === undefined) first = value;
        else if (!equal(value, first)) throw conflictError(ctx, what, rules, valuesOf);
      }
      if (gave) break;
    }
  }
  return first;
}
