// Calls of functions with an `else` chain (OPA v1/topdown/eval.go evalFunc.eval and evalOneRule). Each definition
// is tried on the call's argument values, its chain's branches after it while it gives nothing; with an output
// argument the output's value meets each branch's head before its body runs, so a branch whose value cannot be it
// gives nothing and the next branch is tried. No branch giving a value leaves the function's default. These calls are
// answered here, ahead of the function entry's (L011-functions), which reads a chain's first branch alone.

import { defaultValue } from '../../core/definitions.js';
import { Env } from '../../core/env.js';
import { evaluate, intercept, match } from '../../core/eval.js';
import { nodeAt } from '../../core/rule-tree.js';
import { refPathText } from '../../core/text.js';
import { equal } from '../../core/value.js';
import { agreed, headValues } from './chain.js';

// A head the compiler moves into the body (a ref, a call or a comprehension in it) meets the output only once the
// body has run; any other head meets it first.
const moved = (term) => term.kind === 'Ref' || term.kind === 'Call' || term.kind.endsWith('Compr')
  || (term.items ?? []).some(moved) || (term.entries ?? []).some((pair) => pair.some(moved));

// The envs under which the patterns `patterns` take the values `values`, from `env`.
function bound(patterns, values, env) {
  return patterns.reduce((envs, pattern, i) => envs.flatMap((e) => [...match(pattern, values[i], e)]), [env]);
}

function* branchValues(branch, args, ctx, out) {
  const early = out !== undefined && branch.value !== null && !moved(branch.value);
  for (const env of bound(branch.args ?? [], args, Env.of(ctx))) {
    for (const start of early ? match(branch.value, out, env) : [env]) {
      for (const value of headValues(branch, start)) if (out === undefined || equal(value, out)) yield value;
    }
  }
}

function valueOf(rs, args, ctx, out) {
  const what = `function ${refPathText(rs.path)} produced conflicting values for the same inputs`;
  const value = agreed(ctx, what, rs.rules, (branch) => branchValues(branch, args, ctx, out));
  return value ?? defaultValue(rs, ctx);
}

// Each tuple of the argument terms' values, left to right, with the env that gave it.
function* tuples(terms, env) {
  if (terms.length === 0) {
    yield [[], env];
    return;
  }
  for (const [head, e] of evaluate(terms[0], env)) {
    for (const [rest, e2] of tuples(terms.slice(1), e)) yield [[head, ...rest], e2];
  }
}

function* callValues(call, rs, env) {
  const arity = rs.rules[0]?.args?.length ?? 0;
  if (call.args.length !== arity && call.args.length !== arity + 1) return;
  const output = call.args[arity];
  for (const [args, e] of tuples(call.args.slice(0, arity), env)) {
    const known = output === undefined ? [] : [...evaluate(output, e)];
    if (known.length > 0) {
      for (const [out, e2] of known) {
        const value = valueOf(rs, args, e2.ctx, out);
        if (value !== undefined && equal(value, out)) yield [true, e2];
      }
      continue;
    }
    const value = valueOf(rs, args, e.ctx, undefined);
    if (value === undefined) continue;
    if (output === undefined) yield [value, e];
    else for (const e2 of match(output, value, e)) yield [true, e2];
  }
}

intercept('node', 'Call', (call, env, next) => {
  if (call.target?.kind !== 'function') return next();
  const rs = nodeAt(env.ctx.program.tree, call.target.path)?.rules;
  const chained = rs?.rules.some((rule) => rule.else !== null && rule.else !== undefined);
  return chained ? callValues(call, rs, env) : next();
});
