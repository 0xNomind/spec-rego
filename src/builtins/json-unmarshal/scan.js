// Go's JSON scanner (encoding/json scanner.go), the state machine whose words OPA's JSON builtins report: one step
// per byte of the UTF-8 text, a state function for each place in the grammar, and `invalid character <c> <where>`
// when a byte does not fit. The bytes are the UTF-8 encoding of the Rego string, as Go reads a string's bytes.

export const SCAN = Object.freeze({ CONTINUE: 0, BEGIN: 1, END_OBJECT: 5, END_ARRAY: 8, SKIP: 9, END: 10, ERROR: 11 });
const MAX_DEPTH = 10000;
const KEY = 0;
const VALUE = 1;
const ITEM = 2;

/** The UTF-8 bytes of the string `s` (a lone surrogate as U+FFFD). */
export function utf8Bytes(s) {
  const out = [];
  for (const ch of s) {
    let cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}

export { quoteRuneAt };
export const isSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isDigit = (c) => c >= 0x30 && c <= 0x39;
const isHex = (c) => isDigit(c) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46);
const hex = (n, width) => n.toString(16).padStart(width, '0');
const ESCAPED = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 92: '\\\\' };
const PRINT = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]$/u;
const SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;

// [code point, byte count] of the UTF-8 at `i`; an invalid byte is [-1, 1] (Go's RuneError of width 1).
function runeAt(bytes, i) {
  const c = bytes[i];
  if (c < 0x80) return [c, 1];
  const size = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 0;
  const tail = bytes.slice(i + 1, i + size);
  if (size === 0 || tail.length < size - 1 || tail.some((b) => (b & 0xc0) !== 0x80)) return [-1, 1];
  const cp = tail.reduce((acc, b) => (acc << 6) | (b & 0x3f), c & (0xff >> (size + 1)));
  return [cp, size];
}

// One rune as Go's strconv escapes it inside `quote` (an invalid byte `b` as \xhh).
function escapedRune(cp, quote, b) {
  if (cp < 0) return `\\x${hex(b, 2)}`;
  const ch = String.fromCodePoint(cp);
  if (ch === quote || cp === 92) return `\\${ch}`;
  if (PRINT.test(ch)) return ch;
  if (ESCAPED[cp] !== undefined) return ESCAPED[cp];
  if (cp < 0x20 || cp === 0x7f) return `\\x${hex(cp, 2)}`;
  return cp < 0x10000 ? `\\u${hex(cp, 4)}` : `\\U${hex(cp, 8)}`;
}

// The rune at `i` as Go's jsonwire.QuoteRune writes it: strconv.QuoteRune, an invalid byte as '\x..'.
function quoteRuneAt(bytes, i) {
  if (i >= bytes.length) return "' '";
  const [cp] = runeAt(bytes, i);
  return cp < 0 ? `'\\x${bytes[i].toString(16)}'` : `'${escapedRune(cp, "'", 0)}'`;
}

// The raw text `bytes` as Go's jsonwire.InvalidTextError writes it: one rune quoted, a text with a backtick, an
// invalid byte, a space or a character that does not print as strconv.Quote does, any other in backticks.
function quotedText(bytes) {
  const runes = [];
  for (let i = 0; i < bytes.length;) {
    const [cp, size] = runeAt(bytes, i);
    runes.push([cp, bytes[i]]);
    i += size;
  }
  if (runes.length === 1) return quoteRuneAt(bytes, 0);
  const plain = runes.every(([cp]) => cp >= 0 && cp !== 0x60 && !SPACE.test(String.fromCodePoint(cp)) && PRINT.test(String.fromCodePoint(cp)));
  if (plain) return `\`${runes.map(([cp]) => String.fromCodePoint(cp)).join('')}\``;
  return `"${runes.map(([cp, b]) => escapedRune(cp, '"', b)).join('')}"`;
}

// The scanner's error, as encoding/json over jsontext words it (v2_scanner.go transformSyntacticError): the rune at
// the byte that does not fit, quoted.
const fail = (s, c, where) => {
  s.step = stateError;
  s.err = `invalid character ${quoteRuneAt(s.src, s.at)} ${where}`;
  return SCAN.ERROR;
};
const badEscape = (s, length) => {
  s.step = stateError;
  s.err = `invalid escape sequence ${quotedText(s.src.slice(s.esc, s.esc + length))} in string`;
  return SCAN.ERROR;
};
const stateError = () => SCAN.ERROR;
const go = (s, next, op = SCAN.CONTINUE) => {
  s.step = next;
  return op;
};
const push = (s, kind, next) => {
  s.stack.push(kind);
  s.step = next;
  if (s.stack.length <= MAX_DEPTH) return SCAN.BEGIN;
  s.step = stateError;
  s.err = 'exceeded max depth';
  return SCAN.ERROR;
};

function pop(s) {
  s.stack.pop();
  if (s.stack.length === 0) {
    s.step = stateEndTop;
    s.endTop = true;
  } else s.step = stateEndValue;
}

function stateBeginValue(s, c) {
  if (isSpace(c)) return SCAN.SKIP;
  switch (c) {
    case 0x7b: return push(s, KEY, stateBeginStringOrEmpty);
    case 0x5b: return push(s, ITEM, stateBeginValueOrEmpty);
    case 0x22: return go(s, stateInString, SCAN.BEGIN);
    case 0x2d: return go(s, stateNeg, SCAN.BEGIN);
    case 0x30: return go(s, state0, SCAN.BEGIN);
    case 0x74: return go(s, literal('true', 1), SCAN.BEGIN);
    case 0x66: return go(s, literal('false', 1), SCAN.BEGIN);
    case 0x6e: return go(s, literal('null', 1), SCAN.BEGIN);
    default:
      return c >= 0x31 && c <= 0x39 ? go(s, state1, SCAN.BEGIN) : fail(s, c, 'looking for beginning of value');
  }
}

function stateBeginValueOrEmpty(s, c) {
  if (isSpace(c)) return SCAN.SKIP;
  return c === 0x5d ? stateEndValue(s, c) : stateBeginValue(s, c);
}

function stateBeginStringOrEmpty(s, c) {
  if (isSpace(c)) return SCAN.SKIP;
  if (c !== 0x7d) return stateBeginString(s, c);
  s.stack[s.stack.length - 1] = VALUE;
  return stateEndValue(s, c);
}

function stateBeginString(s, c) {
  if (isSpace(c)) return SCAN.SKIP;
  return c === 0x22 ? go(s, stateInString, SCAN.BEGIN) : fail(s, c, 'looking for beginning of object key string');
}

function afterKey(s, c) {
  if (c !== 0x3a) return fail(s, c, 'after object key');
  s.stack[s.stack.length - 1] = VALUE;
  return go(s, stateBeginValue);
}

function afterValue(s, c) {
  if (c === 0x2c) {
    s.stack[s.stack.length - 1] = KEY;
    return go(s, stateBeginString);
  }
  if (c !== 0x7d) return fail(s, c, 'after object key:value pair');
  pop(s);
  return SCAN.END_OBJECT;
}

function afterItem(s, c) {
  if (c === 0x2c) return go(s, stateBeginValue);
  if (c !== 0x5d) return fail(s, c, 'after array element');
  pop(s);
  return SCAN.END_ARRAY;
}

function stateEndValue(s, c) {
  if (s.stack.length === 0) {
    s.step = stateEndTop;
    s.endTop = true;
    return stateEndTop(s, c);
  }
  if (isSpace(c)) return go(s, stateEndValue, SCAN.SKIP);
  const kind = s.stack[s.stack.length - 1];
  if (kind === KEY) return afterKey(s, c);
  return kind === VALUE ? afterValue(s, c) : afterItem(s, c);
}

// After the top-level value only spaces may come; a byte that is no space is complained of on the next step.
function stateEndTop(s, c) {
  if (!isSpace(c)) fail(s, c, 'after top-level value');
  return SCAN.END;
}

function stateInString(s, c) {
  if (c === 0x22) return go(s, stateEndValue);
  if (c === 0x5c) {
    s.esc = s.at;
    return go(s, stateInStringEsc);
  }
  return c < 0x20 ? fail(s, c, 'in string') : SCAN.CONTINUE;
}

function stateInStringEsc(s, c) {
  if ('bfnrt\\/"'.includes(String.fromCharCode(c))) return go(s, stateInString);
  return c === 0x75 ? go(s, hexDigit(4)) : badEscape(s, 2);
}

const hexDigits = [];
function hexDigit(left) {
  hexDigits[left] ??= (s, c) => (isHex(c) ? go(s, left === 1 ? stateInString : hexDigit(left - 1)) : badEscape(s, 6));
  return hexDigits[left];
}

function stateNeg(s, c) {
  if (c === 0x30) return go(s, state0);
  return c >= 0x31 && c <= 0x39 ? go(s, state1) : fail(s, c, 'in numeric literal');
}

const state1 = (s, c) => (isDigit(c) ? go(s, state1) : state0(s, c));

function state0(s, c) {
  if (c === 0x2e) return go(s, stateDot);
  if (c === 0x65 || c === 0x45) return go(s, stateE);
  return stateEndValue(s, c);
}

const stateDot = (s, c) => (isDigit(c) ? go(s, stateDot0) : fail(s, c, 'in numeric literal'));

function stateDot0(s, c) {
  if (isDigit(c)) return SCAN.CONTINUE;
  return c === 0x65 || c === 0x45 ? go(s, stateE) : stateEndValue(s, c);
}

const stateE = (s, c) => (c === 0x2b || c === 0x2d ? go(s, stateESign) : stateESign(s, c));
const stateESign = (s, c) => (isDigit(c) ? go(s, stateE0) : fail(s, c, 'in numeric literal'));
const stateE0 = (s, c) => (isDigit(c) ? SCAN.CONTINUE : stateEndValue(s, c));

// The rest of the literal `word` from its `at`-th letter.
const literals = new Map();
function literal(word, at) {
  const key = `${word}${at}`;
  if (!literals.has(key)) {
    const want = word.charCodeAt(at);
    const next = at + 1 === word.length ? stateEndValue : literal(word, at + 1);
    literals.set(key, (s, c) => (c === want ? go(s, next) : fail(s, c, `in literal ${word} (expecting '${word[at]}')`)));
  }
  return literals.get(key);
}

/** A scanner at the beginning of a value of `src` (the bytes; the caller sets `at` to each byte's index). */
export function scanner(src) {
  return { step: stateBeginValue, stack: [], err: null, endTop: false, src, at: 0, esc: 0 };
}

/** stateEndValue, for the delayed end of an object or array. */
export const endValue = stateEndValue;

/** Go's json.Valid: the bytes are one JSON value, with spaces around it. */
export function valid(bytes) {
  const s = scanner(bytes);
  for (; s.at < bytes.length; s.at++) if (s.step(s, bytes[s.at]) === SCAN.ERROR) return false;
  if (s.err !== null) return false;
  if (s.endTop) return true;
  s.step(s, 0x20);
  return s.endTop;
}
