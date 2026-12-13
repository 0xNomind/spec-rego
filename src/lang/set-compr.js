// L027-set-compr: Set comprehensions `{t | body}`. Its row is in DESIGN.md "Leaves".
//
// OPA's biunifyComprehensionSet adds the head's value for every solution of the body, which sees the bindings around
// it and keeps its own; of equal values the first one added stands. Every name the body declares for itself, by
// `:=` (a variable, or the variables of an array or object pattern), `some x` or `some k, v in xs`, is a fresh local
// of the comprehension in OPA (rewriteLocalVars), so the body starts with no outer binding of any of those names.

import { Env } from '../core/env.js';
import { evalBody, evaluate } from '../core/eval.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { setOf } from '../core/value.js';
import './set-compr/safety.js';

function collect(pattern, names) {
  if (pattern === null || pattern === undefined) return;
  switch (pattern.kind) {
    case 'Var':
      names.push(pattern.name);
      break;
    case 'ArrayTerm':
      pattern.items.forEach((item) => collect(item, names));
      break;
    case 'ObjectTerm':
      pattern.entries.forEach(([, value]) => collect(value, names));
      break;
    default:
  }
}

function declaredBy(literal, names) {
  if (literal.kind === 'Some') literal.vars.forEach((v) => collect(v, names));
  if (literal.kind === 'SomeIn') {
    collect(literal.key, names);
    collect(literal.value, names);
  }
  const call = literal.kind === 'Expr' ? literal.term : null;
  if (call?.kind === 'Call' && (call.target?.name === 'assign' || call.infix === ':=')) collect(call.args[0], names);
}

// The env the body of `node` starts from: `outer` less the names the body declares.
function startOf(node, outer) {
  const names = [];
  node.body.forEach((literal) => declaredBy(literal, names));
  if (!names.some((name) => outer.isBound(name))) return outer;
  let env = Env.of(outer.ctx);
  for (const name of outer.names().reverse()) if (!names.includes(name)) env = env.bind(name, outer.lookup(name));
  return env;
}

function* headValues(node, env) {
  for (const solution of evalBody(node.body, startOf(node, env))) for (const pair of evaluate(node.term, solution)) yield pair[0];
}

defineSyntax('comprehension', 'set', (p, term, open) => {
  const body = p.parseBody('}');
  return body.length > 0 ? { kind: 'SetCompr', text: p.text(open), term, body } : p.fail('empty set comprehension body');
});

defineNode('SetCompr', function* setComprehension(node, env) {
  yield [setOf(headValues(node, env)), env];
});
