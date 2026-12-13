// The unsafe variables of set comprehensions, as OPA's compiler finds them (v1/ast/compile.go,
// reorderComprehensionSafety): a variable of the head must occur in the comprehension's body or be one the
// comprehension closes over (a variable of an enclosing body, of an enclosing comprehension's body, or a rule's
// argument), else it is `var x is unsafe`; then the body must bind every variable it reads, with the ones it closes
// over bound. The core's check of a body (compiler/modules/safety.js checkUnsafe) never looks inside a comprehension,
// so it is run here over each set comprehension's body, behind one literal that binds what the body closes over.

import { checkUnsafe } from '../../compiler/modules/safety.js';
import { walk } from '../../core/ast-walk.js';
import { afterStages } from '../../core/compile.js';
import { CODES, compileErrors } from '../../core/errors.js';

const CLOSURES = ['ArrayCompr', 'SetCompr', 'ObjectCompr', 'Every'];
const ROOTS = ['input', 'data'];

// The variable names under `nodes` in the order met: nothing inside a closure, no called function's name, no
// `with` target, and a `_` (`_$<n>`) only when `wild`.
function namesUnder(nodes, wild = false) {
  const names = [];
  walk(nodes, (node) => {
    if (CLOSURES.includes(node.kind)) {
      if (node.kind === 'Every') names.push(...namesUnder([node.domain], wild));
      return false;
    }
    if (node.kind === 'Call') names.push(...namesUnder(node.args, wild));
    else if (node.with?.length > 0) names.push(...namesUnder([{ ...node, with: [] }], wild), ...namesUnder(node.with.map((m) => m.value), wild));
    else if (node.kind === 'Var' && !ROOTS.includes(node.name) && (wild || !node.name.startsWith('_$'))) names.push(node.name);
    return node.kind !== 'Call' && !(node.with?.length > 0);
  });
  return names;
}

// The closures directly under `nodes`, none inside another.
function closuresUnder(nodes) {
  const found = [];
  walk(nodes, (node) => !(CLOSURES.includes(node.kind) && found.push(node)));
  return found;
}

const binder = (names) => ({
  kind: 'Expr', text: '', negated: false, with: [],
  term: {
    kind: 'Call', text: '', infix: ':=', target: { kind: 'builtin', name: 'assign' },
    fn: { kind: 'Ref', text: 'assign', head: { kind: 'Var', name: 'assign', text: 'assign' }, path: [] },
    args: [{ kind: 'ArrayTerm', text: '', items: names.map((name) => ({ kind: 'Var', name, text: name })) }, { kind: 'Scalar', text: 'null', value: null }],
  },
});

const refusal = (errors) => compileErrors(errors.map(({ code, message }) => ({ code, message: message.replace(/^var _\$\d+ /, 'var _ ') })));

// `$head = term`: how OPA's compiler (rewriteComprehensionTerms) moves a head that needs evaluation into the body.
const headLiteral = (term) => ({
  kind: 'Expr', text: '', negated: false, with: [],
  term: { kind: 'Call', text: '', infix: '=', target: { kind: 'builtin', name: 'eq' }, fn: { kind: 'Ref', text: 'eq', head: { kind: 'Var', name: 'eq', text: 'eq' }, path: [] }, args: [{ kind: 'Var', name: '$head', text: '$head' }, term] },
});

// Whether `term` needs evaluation (a ref, a call or a closure in it), which makes OPA move it into the body.
function evaluated(term) {
  let found = false;
  walk([term], (node) => {
    found ||= node.kind === 'Ref' || node.kind === 'Call' || CLOSURES.includes(node.kind);
    return !found;
  });
  return found;
}

function checkSet(compr, outer, tree) {
  const moved = evaluated(compr.term);
  if (!moved) {
    const own = new Set(namesUnder(compr.body));
    const loose = namesUnder([compr.term], true).find((name) => !own.has(name) && !outer.has(name));
    if (loose !== undefined) throw refusal([{ code: CODES.unsafeVar, message: `var ${loose} is unsafe` }]);
  }
  const errors = [];
  checkUnsafe([], tree, [binder([...outer]), ...compr.body, ...(moved ? [headLiteral(compr.term)] : [])], errors);
  if (errors.length > 0) throw refusal(errors);
}

// Every set comprehension of the body `literals` checked: a closure sees `outer` and the names of the literals before
// its own, as OPA's checks see the body in the order they run it. The names of the whole body are returned.
function visitBody(literals, outer, tree) {
  let seen = new Set(outer);
  for (const literal of literals) {
    visitTerms([literal], seen, tree);
    seen = new Set([...seen, ...namesUnder([literal])]);
  }
  return seen;
}

// Every set comprehension under `nodes` checked, `outer` the names visible there. A comprehension's head runs after
// its body, so a closure in it sees the whole body.
function visitTerms(nodes, outer, tree) {
  for (const closure of closuresUnder(nodes)) {
    if (closure.kind === 'Every') {
      visitTerms([closure.domain], outer, tree);
      visitBody(closure.body, new Set([...outer, ...namesUnder([closure.key, closure.value].filter(Boolean))]), tree);
      continue;
    }
    if (closure.kind === 'SetCompr') checkSet(closure, outer, tree);
    const after = visitBody(closure.body, outer, tree);
    visitTerms([closure.term, closure.key, closure.value].filter((t) => t?.kind !== undefined), after, tree);
  }
}

afterStages((program) => {
  for (const module of program.modules) {
    for (const rule of module.rules) {
      for (let link = rule; link !== null && link !== undefined; link = link.else) {
        const after = visitBody(link.body, new Set(namesUnder(link.args ?? [])), program.tree);
        visitTerms([...link.ref.path, link.key, link.value].filter((t) => t !== null && t !== undefined), after, program.tree);
      }
    }
  }
  visitBody(program.query, new Set(), program.tree);
});
