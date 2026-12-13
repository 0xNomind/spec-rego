// Complete rules with an `else` chain (OPA v1/topdown/eval.go evalVirtualComplete.evalValue). The complete-rule
// entry the evaluation core asks for a rule set's value (L007-complete) reads a chain's first branch alone and puts
// every value of a chain on the definition at its head; so a rule set that holds a chain is answered here, and one
// whose branches all give nothing goes back to that entry, which gives its default.

import { Env } from '../../core/env.js';
import { CODES, RegoError, regoError } from '../../core/errors.js';
import { ruleOf } from '../../core/registry.js';
import { refPathText } from '../../core/text.js';
import { agreed, branches, headValues } from './chain.js';

// The values of one branch from an empty env. A builtin's error inside it, not strict, ends the branch there and is
// set aside, as the complete-rule entry does; strict, it stops the query.
function* branchValues(branch, ctx) {
  try {
    yield* headValues(branch, Env.of(ctx));
  } catch (err) {
    const builtin = err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
    if (!builtin || ctx.strict) throw err;
    ctx.builtinErrors.push(err);
  }
}

const chained = (rs) => rs.rules.some((rule) => rule.else !== null && rule.else !== undefined);

const entry = ruleOf('complete');
const valueOfSet = entry.value;
const prepared = entry.prepare;

// OPA's parser ends a chain at a branch with no body, so an `else` after one is a parse error, and so is a branch
// with neither a value nor a body; the parser core reads both, and the compiler readies a program before its stages,
// so they are refused there.
entry.prepare = (program) => {
  for (const module of program.modules) {
    for (const rule of module.rules) {
      if ([...branches(rule.else)].some((b) => b.body.length === 0 && (b.else || b.value === null))) throw regoError(CODES.parse, 'unexpected else keyword');
    }
  }
  if (typeof prepared === 'function') prepared(program);
};

entry.value = (rs, ctx) => {
  if (!chained(rs)) return valueOfSet(rs, ctx);
  const what = `rule ${refPathText(rs.path)} produced conflicting values`;
  const value = agreed(ctx, what, rs.rules, (branch) => branchValues(branch, ctx));
  return value === undefined ? valueOfSet(rs, ctx) : value;
};
