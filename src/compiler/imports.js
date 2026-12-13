// L016-imports: Imports: `import data.…` and `import input.…`, with and without `as`, the no-op imports (`rego.v1`,
// `future.keywords.*`), their compile errors. Its row is in DESIGN.md "Leaves".
//
// The `imports` stage, the first of the compile, as OPA v1.23.0 has it:
// - The import forms its parser refuses (v1/ast/parser.go parseImport, futureImport, regoImport) are refused here as
//   rego_parse_error, since the parser core reads them: a path segment that is no string (`data.x[0]`), an alias
//   `input` or `data`, a path ending in a keyword with no alias, a `future` import other than `future.keywords` or
//   `future.keywords.<k>` for a keyword a v1 module may import, a `rego` import other than `rego.v1` or `rego.v2`,
//   and an aliased `future` or `rego` import.
// - Two imports of one module under one name are `import must not shadow <the first>` (checkDuplicateImports), the
//   import written as OPA prints it.
// - An `input` import's name, where no local of the rule hides it, reads the input document at its path: rewritten
//   here with the resolver the modules stage uses for `data` imports, which it resolves itself.

import { CODES, compileErrors, regoError } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { KEYWORDS } from '../core/syntax.js';
import { refPathText } from '../core/text.js';
import { resolveRule } from './modules/resolve.js';

// The keywords `future.keywords.<k>` may name in a v1 module: v0's future keywords and the capabilities' own.
const FUTURE = new Set(['in', 'every', 'contains', 'if', 'and', 'not', 'or']);
const ROOTS = new Set(['data', 'input']);

const segmentsOf = (imp) => imp.path.path.map((segment) => segment.value);

function badSpecial(head, names, alias) {
  if (head === 'future') return alias !== null || names[0] !== 'keywords' || names.length > 2 || (names.length === 2 && !FUTURE.has(names[1]));
  return alias !== null || names.length !== 1 || (names[0] !== 'v1' && names[0] !== 'v2');
}

// Whether OPA's parser refuses `imp`.
function refused(imp) {
  if (imp.path.path.some((segment) => segment.kind !== 'Scalar' || typeof segment.value !== 'string')) return true;
  if (ROOTS.has(imp.alias)) return true;
  const head = imp.path.head.name;
  const names = segmentsOf(imp);
  if (head === 'future' || head === 'rego') return badSpecial(head, names, imp.alias);
  return imp.alias === null && names.length > 0 && KEYWORDS.includes(names[names.length - 1]);
}

// The name an import is known by: its alias, else the last segment of its path (OPA's Import.Name).
const nameOf = (imp) => imp.alias ?? (imp.path.path.length > 0 ? imp.path.path[imp.path.path.length - 1].value : imp.path.head.name);

// The import as OPA prints it: `import data.lib.foo`, `import input["a b"] as x`.
function printed(imp) {
  const path = `${imp.path.head.name}${refPathText(segmentsOf(imp)).slice('data'.length)}`;
  return `import ${path}${imp.alias === null ? '' : ` as ${imp.alias}`}`;
}

function duplicates(module) {
  const seen = new Map();
  const errors = [];
  for (const imp of module.imports) {
    const first = seen.get(nameOf(imp));
    if (first === undefined) seen.set(nameOf(imp), imp);
    else errors.push({ code: CODES.compile, message: `import must not shadow ${printed(first)}` });
  }
  return errors;
}

const NO_TREE = { key: null, path: [], children: new Map(), rules: null };

// Each rule of `module` with its `input` imports' names read as the input document.
function readInputImports(module) {
  const aliases = new Map();
  for (const imp of module.imports) if (imp.path.head.name === 'input') aliases.set(nameOf(imp), { ref: imp.path, text: imp.text });
  if (aliases.size === 0) return;
  const ctx = { tree: NO_TREE, lookupNode: () => undefined, pkgScalars: module.package.path, pkgRules: new Set(), locals: new Set(), aliases };
  for (const rule of module.rules) resolveRule(rule, ctx);
}

/** resolveImports(program): the `imports` stage: every alias resolved to its ref, the import errors. */
export function resolveImports(program) {
  const named = program.modules.map((module, i) => [`module-${i}.rego`, module]);
  const ordered = named.sort(([a], [b]) => (a < b ? -1 : 1)).map(([, module]) => module);
  for (const module of ordered) if (module.imports.some(refused)) throw regoError(CODES.parse, 'unexpected import');
  const errors = ordered.flatMap(duplicates);
  if (errors.length > 0) throw compileErrors(errors);
  for (const module of program.modules) readInputImports(module);
}

defineStage('imports', resolveImports);
