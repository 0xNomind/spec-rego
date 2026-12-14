// L067-json-unmarshal: json.unmarshal, json.is_valid, Go's messages for a bad text. Its row is in DESIGN.md "Leaves".
//
// As OPA v1.23.0 (topdown/encoding.go): json.is_valid is Go's json.Valid over the string's bytes, false for an operand
// that is no string; json.unmarshal reads the text with util.UnmarshalJSON (json/read.js) and turns the value into a
// Rego value (ast.InterfaceToValue): numbers keep their text, an object's repeated key keeps its last value, and a
// number whose exponent is out of bounds is refused (ast.NumberChecked). Its failures are the builtin's own errors in
// Go's words (json/scan.js), `json.unmarshal: invalid character 'x' looking for beginning of value`.

import { num } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { arrayOf, isString, objectOf } from '../core/value.js';
import { numberProblem, readValue, trailingError, unquote } from './json-unmarshal/read.js';
import { isSpace, utf8Bytes, valid } from './json-unmarshal/scan.js';

const WORDS = { 0x74: [true, 4], 0x66: [false, 5], 0x6e: [null, 4] };
const NUMBER_BYTE = /[-+.eE0-9]/;

// The values of a text the scanner accepted, read from its bytes.
class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.problem = null;
  }

  skip(i) {
    let at = i;
    while (isSpace(this.bytes[at])) at++;
    return at;
  }

  stringEnd(i) {
    let at = i + 1;
    while (this.bytes[at] !== 0x22) at += this.bytes[at] === 0x5c ? 2 : 1;
    return at + 1;
  }

  numberEnd(i) {
    let at = i;
    while (at < this.bytes.length && NUMBER_BYTE.test(String.fromCharCode(this.bytes[at]))) at++;
    return at;
  }

  // [value, the index after it] of the value at or after `i`.
  value(i) {
    const at = this.skip(i);
    const c = this.bytes[at];
    if (c === 0x7b) return this.object(at + 1);
    if (c === 0x5b) return this.array(at + 1);
    if (c === 0x22) return [unquote(this.bytes, at, this.stringEnd(at)), this.stringEnd(at)];
    if (WORDS[c] !== undefined) return [WORDS[c][0], at + WORDS[c][1]];
    const end = this.numberEnd(at);
    const text = String.fromCharCode(...this.bytes.slice(at, end));
    this.problem ??= numberProblem(text);
    return [num(text), end];
  }

  array(i) {
    const items = [];
    let at = this.skip(i);
    while (this.bytes[at] !== 0x5d) {
      const [item, next] = this.value(at);
      items.push(item);
      at = this.skip(next);
      if (this.bytes[at] === 0x2c) at = this.skip(at + 1);
    }
    return [arrayOf(items), at + 1];
  }

  object(i) {
    const pairs = [];
    let at = this.skip(i);
    while (this.bytes[at] !== 0x7d) {
      const keyEnd = this.stringEnd(at);
      const key = unquote(this.bytes, at, keyEnd);
      const [item, next] = this.value(this.skip(keyEnd) + 1);
      pairs.push([key, item]);
      at = this.skip(next);
      if (this.bytes[at] === 0x2c) at = this.skip(at + 1);
    }
    return [objectOf(pairs), at + 1];
  }
}

// A trailing scalar as Go's %s prints the token Decoder.Token gives for it (null for a `null`, which is no token).
function scalarText(bytes) {
  return (from, to) => {
    const c = bytes[from];
    if (c === 0x22) return unquote(bytes, from, to);
    if (c === 0x74 || c === 0x66) return `%!s(bool=${c === 0x74})`;
    if (c === 0x6e) return null;
    return String.fromCharCode(...bytes.slice(from, to));
  };
}

/** unmarshal(name, text): the value of the JSON `text`; throws the eval_builtin_error of the builtin `name`. */
export function unmarshal(name, text) {
  const bytes = utf8Bytes(text);
  const first = readValue(bytes, 0);
  if (first.error !== undefined) throw builtinError(name, first.error);
  const trailing = trailingError(bytes, first.end, scalarText(bytes));
  if (trailing !== null) throw builtinError(name, trailing);
  const reader = new Reader(bytes);
  const [value] = reader.value(0);
  if (reader.problem !== null) throw builtinError(name, reader.problem);
  return value;
}

defineBuiltin('json.unmarshal', { fn: ([text], bctx) => unmarshal(bctx.name, operandOf(bctx.name, 1, text, 'string')) });
defineBuiltin('json.is_valid', { fn: ([text]) => isString(text) && valid(utf8Bytes(text)) });
