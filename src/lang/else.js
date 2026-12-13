// L017-else: `else` chains on complete rules and functions. Its row is in DESIGN.md "Leaves".
//
// A definition with an `else` chain gives its own head's values when its body holds; when it gives nothing, the
// first branch of the chain that does gives the definition's values, a branch with no value giving `true`
// (OPA v1/topdown/eval.go). Every value is held against the first one the definitions give, and the conflict error
// names each value with the branch that gave it (else/chain.js). The `else` entry answers a chain's values to the
// core's readers (core/definitions.js); complete rule sets and function calls that hold a chain are answered by
// else/complete.js and else/calls.js, ahead of the entries that read a chain's first branch alone.

import { defineRule } from '../core/registry.js';
import { branches, headValues } from './else/chain.js';
import './else/calls.js';
import './else/complete.js';

// values(rule, env, args, accepts): the values of the first branch after `rule` that gives any value `accepts` takes.
function* values(rule, env, _args, accepts = () => true) {
  for (const branch of branches(rule.else)) {
    let gave = false;
    for (const value of headValues(branch, env)) {
      if (!accepts(value)) continue;
      gave = true;
      yield value;
    }
    if (gave) return;
  }
}

defineRule('else', { values });
