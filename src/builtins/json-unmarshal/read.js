// OPA's util.UnmarshalJSON over Go's json.Decoder (encoding/json stream.go), with numbers kept as their text
// (UseNumber): the first value is read whole (Decode: io.EOF on a text with no value, io.ErrUnexpectedEOF on one
// cut short), then one more token is asked for, and anything but the end of the text is an error, written as OPA
// writes it (`error: invalid character '%s' after top-level value`, Go's %s of the token: a bool reads
// `%!s(bool=true)`, and a `null` is no token at all). The value's numbers are then checked as ast.NumberChecked does.

import { SCAN, endValue, isSpace, quoteRuneAt, scanner } from './scan.js';

/** The end of the value that starts at or after `from` ({end}), or the error that stops it ({error}). */
export function readValue(bytes, from) {
  const s = scanner(bytes);
  for (s.at = from; s.at < bytes.length; s.at++) {
    const op = s.step(s, bytes[s.at]);
    if (op === SCAN.END) return { end: s.at };
    if ((op === SCAN.END_OBJECT || op === SCAN.END_ARRAY) && endValue(s, 0x20) === SCAN.END) return { end: s.at + 1 };
    if (op === SCAN.ERROR) return { error: s.err };
  }
  if (s.step(s, 0x20) === SCAN.END) return { end: bytes.length };
  return { error: bytes.slice(from).some((c) => !isSpace(c)) ? 'unexpected EOF' : 'EOF' };
}

// A string's value: Go's unquote, a lone surrogate escape (or a broken pair) read as U+FFFD.
function unquote(bytes, from, to) {
  let out = '';
  let i = from + 1;
  while (i < to - 1) {
    const c = bytes[i];
    if (c !== 0x5c) {
      const [cp, size] = codePoint(bytes, i);
      out += String.fromCodePoint(cp);
      i += size;
      continue;
    }
    const [text, size] = escape(bytes, i);
    out += text;
    i += size;
  }
  return out;
}

const SIMPLE = { 0x62: '\b', 0x66: '\f', 0x6e: '\n', 0x72: '\r', 0x74: '\t', 0x5c: '\\', 0x2f: '/', 0x22: '"' };
const u4 = (bytes, i) => (bytes[i] === 0x5c && bytes[i + 1] === 0x75 ? parseInt(String.fromCharCode(...bytes.slice(i + 2, i + 6)), 16) : -1);

function escape(bytes, i) {
  const c = bytes[i + 1];
  if (c !== 0x75) return [SIMPLE[c], 2];
  const high = u4(bytes, i);
  if (high < 0xd800 || high > 0xdfff) return [String.fromCharCode(high), 6];
  const low = u4(bytes, i + 6);
  if (high < 0xdc00 && low >= 0xdc00 && low <= 0xdfff) return [String.fromCharCode(high, low), 12];
  return ['�', 6];
}

function codePoint(bytes, i) {
  const c = bytes[i];
  if (c < 0x80) return [c, 1];
  if (c < 0xe0) return [((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f), 2];
  if (c < 0xf0) return [((c & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f), 3];
  return [((c & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f), 4];
}

// The trailing token after the first value, as Decoder.Token gives it: null at the end of the text (or for a
// `null`), else the error OPA's UnmarshalJSON makes of it.
export function trailingError(bytes, at, scalarText) {
  let i = at;
  while (i < bytes.length && isSpace(bytes[i])) i++;
  if (i === bytes.length) return null;
  const c = bytes[i];
  if (c === 0x5b || c === 0x7b) return `error: invalid character '${String.fromCharCode(c)}' after top-level value`;
  if (c === 0x5d || c === 0x7d || c === 0x3a || c === 0x2c) return `invalid character ${quoteRuneAt(bytes, i)} looking for beginning of value`;
  const next = readValue(bytes, i);
  if (next.error !== undefined) return next.error;
  const token = scalarText(i, next.end);
  return token === null ? null : `error: invalid character '${token}' after top-level value`;
}

const INT64 = 2n ** 63n;
const MAX_EXP = 2147483647;
const POW5_LIMIT = MAX_EXP / Math.log2(5);

// Why OPA's ast.NumberChecked refuses the number `text`, or null: an exponent beyond its bound (the binary exponent
// of the value as Go's big.Float reads it past ±100000), or one big.Float cannot read at all.
export function numberProblem(text) {
  const e = text.search(/[eE]/);
  if (e < 0) return null;
  const exp = Number(text.slice(e + 1));
  if (Number.isSafeInteger(exp) && e + Math.abs(exp) <= 25000) return null;
  const m = /^-?(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  const big = BigInt(m[3]);
  if (big >= INT64 || big < -INT64) return 'invalid number: invalid float';
  const mant = `${m[1]}${m[2] ?? ''}`.replace(/^0+/, '');
  if (mant === '') return null;
  const bits = BigInt(mant).toString(2).length;
  const exp5 = Number(big) - (m[2]?.length ?? 0);
  const exp2 = bits + exp5;
  if (exp2 > MAX_EXP || exp2 < -MAX_EXP - 1) return 'invalid number: invalid float';
  if (exp5 > POW5_LIMIT) return 'invalid number: number too big';
  if (exp5 < -POW5_LIMIT) return null;
  const binary = Math.floor(Math.log2(Number(`0.${mant.slice(0, 17)}`)) + mant.length * Math.log2(10) + exp5 * Math.log2(10)) + 1;
  return binary > 1e5 || binary < -1e5 ? 'invalid number: number too big' : null;
}

export { unquote };
