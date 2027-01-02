/**
 * Reads Python as far as CircuitPython knows it, and runs none of it. readPython() gives a tree of statements, or throws a
 * PythonError with the line that cannot be read. program-check.mjs follows the pins of a board through that tree.
 *
 * Values are { t: "name" | "const" | "attr" | "call" | "index" | "seq" | "dict" | "comp" | "lambda" | "either" | "mix", line, … }.
 * "mix" stands for every other operation: its parts are there, and what comes out is not worked out.
 */
export class PythonError extends Error {
  constructor(message, line) { super(message); this.line = line; }
}

const KEYWORDS = new Set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" "));
const OPERATORS = ["**=", "//=", ">>=", "<<=", "...", "**", "//", ">>", "<<", "<=", ">=", "==", "!=", "->", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "@=", ":="];
const ASSIGNS = new Set(["+=", "-=", "*=", "/=", "//=", "%=", "**=", ">>=", "<<=", "&=", "|=", "^=", "@="]);
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?[jJ]?)/y;
const NAME = /[\p{L}_][\p{L}\p{N}_]*/uy, STRING = /(?:[rRbBuUfF]{0,2})("""|'''|"|')/y, ESCAPES = { n: "\n", t: "\t", r: "\r", "0": "\0" };

/** → [{ kind: "name"|"word"|"number"|"text"|"op"|"line"|"in"|"out"|"end", value, line }] */
function tokens(source) {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"), out = [], depths = [0], open = [];
  let at = 0, line = 1, fresh = true;
  const add = (kind, value) => out.push({ kind, value, line });
  while (at < text.length) {
    if (fresh && !open.length) {
      let depth = 0;
      for (; /[ \t\f]/.test(text[at] ?? ""); at++) depth = text[at] === "\t" ? (depth >> 3) + 1 << 3 : text[at] === "\f" ? 0 : depth + 1;
      if (at >= text.length) break;
      if (text[at] !== "\n" && text[at] !== "#") {
        if (depth > depths.at(-1)) { depths.push(depth); add("in"); }
        for (; depth < depths.at(-1); add("out")) depths.pop();
        if (depth !== depths.at(-1)) throw new PythonError("this line is indented less than the one before, and no line above it is indented as far", line);
      }
    }
    fresh = false;
    const c = text[at];
    if (c === "#") { while (at < text.length && text[at] !== "\n") at++; continue; }
    if (c === "\n") {
      if (!open.length && !["line", "in", "out", undefined].includes(out.at(-1)?.kind)) add("line");
      at++; line++; fresh = true;
      continue;
    }
    if (/[ \t\f]/.test(c)) { at++; continue; }
    if (c === "\\" && text[at + 1] === "\n") { at += 2; line++; continue; }
    STRING.lastIndex = at;
    const quote = STRING.exec(text);
    if (quote) {
      const end = quote[1], raw = /[rR]/.test(quote[0]), from = line;
      let value = "";
      for (at = STRING.lastIndex; !text.startsWith(end, at);) {
        if (at >= text.length || text[at] === "\n" && end.length === 1) throw new PythonError("a text that starts here has no closing quote", from);
        if (text[at] === "\\") { const next = text[at + 1] ?? ""; if (next === "\n") line++; value += raw ? "\\" + next : next === "\n" ? "" : ESCAPES[next] ?? next; at += 2; continue; }
        if (text[at] === "\n") line++;
        value += text[at++];
      }
      at += end.length;
      out.push({ kind: "text", value, line: from });
      continue;
    }
    NAME.lastIndex = at;
    const name = NAME.exec(text)?.[0];
    if (name) { add(KEYWORDS.has(name) ? "word" : "name", name); at += name.length; continue; }
    NUMBER.lastIndex = at;
    const number = /[\d.]/.test(c) && NUMBER.exec(text)?.[0];
    if (number) { add("number", Number(number.replace(/_/g, ""))); at += number.length; continue; }
    const op = OPERATORS.find((o) => text.startsWith(o, at)) ?? c;
    if (!/^[-+*/%@&|^~<>=!().,:;[\]{}]+$/.test(op) || op === "!") throw new PythonError(`“${c}” has no place in Python`, line);
    if ("([{".includes(op)) open.push({ op, line });
    else if (")]}".includes(op)) {
      const was = open.pop();
      if (!was || "([{".indexOf(was.op) !== ")]}".indexOf(op)) throw new PythonError(`“${op}” closes nothing that is open here`, line);
    }
    add("op", op);
    at += op.length;
  }
  if (open.length) throw new PythonError(`“${open.at(-1).op}” is opened here and never closed. The program may be cut off`, open.at(-1).line);
  if (!["line", "out", undefined].includes(out.at(-1)?.kind)) add("line");
  while (depths.pop()) add("out");
  add("end");
  return out;
}

/** @param {string} source → its statements */
export function readPython(source) {
  const list = tokens(source);
  let at = 0;
  const now = () => list[at];
  const is = (value, kind) => { const { kind: k, value: v } = now(); return (kind ? k === kind : k === "op" || k === "word") && v === value; };
  const fail = () => { const { kind, value, line } = now(); throw new PythonError(kind === "line" || kind === "end" ? "this line ends too early" : kind === "in" ? "this line is indented, and the one above does not open a block" : kind === "out" ? "a block ends here before it has begun" : `“${value}” does not fit here`, line); };
  const take = (value) => (is(value) ? list[at++] : null);
  const need = (value) => take(value) ?? fail();
  const word = () => (now().kind === "name" ? list[at++].value : fail());
  const node = (t, more, line = now().line) => ({ t, line, ...more });
  const mix = (parts, line) => node("mix", { parts }, line);

  // ---------- values
  /** One after another with commas, until something that cannot start a value. */
  function commas(one, ends) {
    const items = [one()];
    while (take(",")) { if (ends()) return { items, comma: true }; items.push(one()); }
    return { items, comma: items.length > 1 };
  }
  const stops = () => ["line", "end", "in", "out"].includes(now().kind) || now().kind === "op" && ([")", "]", "}", "=", ":", ";"].includes(now().value) || ASSIGNS.has(now().value)) || is("in") || is("for") || is("async");
  /** With stars and commas: 1, *rest */
  function values(one = starred, ends = stops) {
    const { line } = now(), { items, comma } = commas(one, ends);
    return comma ? node("seq", { items }, line) : items[0];
  }
  const starred = () => { const { line } = now(); return take("*") ? node("star", { of: binary(0) }, line) : value(); };
  function value() {
    const { line } = now();
    if (take("lambda")) { const params = parameters(":"); need(":"); return node("lambda", { params, body: value() }, line); }
    if (take("yield")) return mix(take("from") ? [value()] : stops() ? [] : [values()], line);
    const first = or();
    if (now().kind === "op" && now().value === ":=") { at++; if (first.t !== "name") fail(); return node("walrus", { name: first.name, of: value() }, line); }
    if (!take("if")) return first;
    const test = or(); need("else");
    return node("either", { test, yes: first, no: value() }, line);
  }
  /** and, or: the value is one of them. */
  function or() {
    const { line } = now(), items = [not()];
    while (take("and") || take("or")) items.push(not());
    return items.length > 1 ? node("any", { items }, line) : items[0];
  }
  const not = () => { const { line } = now(); return take("not") ? mix([not()], line) : compared(); };
  function compared() {
    const { line } = now(), parts = [binary(0)];
    for (;;) {
      if (["<", ">", "==", "!=", "<=", ">="].some(take) || take("in")) parts.push(binary(0));
      else if (take("is")) { take("not"); parts.push(binary(0)); }
      else if (is("not") && list[at + 1].value === "in") { at += 2; parts.push(binary(0)); }
      else return parts.length > 1 ? mix(parts, line) : parts[0];
    }
  }
  const LEVELS = [["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], ["*", "/", "//", "%", "@"]];
  function binary(level) {
    if (level === LEVELS.length) return unary();
    const { line } = now(), items = [binary(level + 1)], signs = [];
    for (let sign; (sign = LEVELS[level].find(take));) { signs.push(sign); items.push(binary(level + 1)); }
    return !signs.length ? items[0] : signs.every((s) => s === "+") ? node("plus", { items }, line) : mix(items, line);
  }
  function unary() {
    const { line } = now(), sign = ["-", "+", "~"].find(take);
    if (sign) { const of = unary(); return sign === "-" && of.t === "const" && typeof of.value === "number" ? { ...of, value: -of.value } : mix([of], line); }
    take("await");
    const base = trailers(atom());
    return take("**") ? mix([base, unary()], line) : base;
  }
  function trailers(of) {
    for (;;) {
      const { line } = now();
      if (take(".")) of = node("attr", { of, name: word() }, line);
      else if (take("(")) of = node("call", { of, args: args() }, line);
      else if (take("[")) { const key = values(slice, () => is("]")); need("]"); of = node("index", { of, key }, line); }
      else return of;
    }
  }
  function slice() {
    const { line } = now(), ends = () => is(":") || is("]") || is(",");
    const parts = ends() ? [] : [value()];
    if (!is(":")) return parts[0] ?? fail();
    while (take(":")) if (!ends()) parts.push(value());
    return node("slice", { parts }, line);
  }
  /** What stands between the brackets of a call, and the closing one. */
  function args() {
    const out = [];
    while (!take(")")) {
      if (take("**")) out.push({ star: 2, value: value() });
      else if (take("*")) out.push({ star: 1, value: value() });
      else if (now().kind === "name" && list[at + 1].kind === "op" && list[at + 1].value === "=") { const name = word(); at++; out.push({ name, value: value() }); }
      else { const v = value(); out.push({ value: is("for") || is("async") ? comprehension(v) : v }); }
      if (!is(")")) need(",");
    }
    return out;
  }
  function comprehension(item, key) {
    const { line } = now(), loops = [];
    while (is("for") || is("async")) {
      take("async"); need("for");
      const target = values(() => binary(0)); need("in");
      const loop = { target, of: or(), tests: [] };
      while (take("if")) loop.tests.push(or());
      loops.push(loop);
    }
    return node("comp", { item, loops, ...(key && { key }) }, line);
  }
  function atom() {
    const { kind, value: v, line } = now();
    if (kind === "name") { at++; return node("name", { name: v }, line); }
    if (kind === "number") { at++; return node("const", { value: v }, line); }
    if (kind === "text") { let text = ""; while (now().kind === "text") text += list[at++].value; return node("const", { value: text }, line); }
    if (kind === "word" && ["True", "False", "None"].includes(v)) { at++; return node("const", { value: v === "True" ? true : v === "False" ? false : null }, line); }
    if (take("...")) return node("const", { value: null }, line);
    if (take("(") || take("[")) {
      const end = v === "(" ? ")" : "]";
      if (take(end)) return node("seq", { items: [] }, line);
      const first = starred();
      if (is("for") || is("async")) { const c = comprehension(first); need(end); return c; }
      const items = [first];
      let comma = false;
      while (take(",")) { comma = true; if (is(end)) break; items.push(starred()); }
      need(end);
      return end === ")" && !comma ? first : node("seq", { items }, line);
    }
    if (take("{")) {
      const pairs = [];
      while (!take("}")) {
        if (take("**")) { pairs.push({ value: value() }); if (!is("}")) need(","); continue; }
        const key = starred(), pair = take(":") ? { key, value: value() } : { value: key };
        if (is("for") || is("async")) { const c = comprehension(pair.value, pair.key); need("}"); return c; }
        pairs.push(pair);
        if (!is("}")) need(",");
      }
      return node("dict", { pairs }, line);
    }
    return fail();
  }
  function parameters(end) {
    const out = [];
    while (!is(end)) {
      if (take("/")) { /* only says how to call it */ } else {
        const star = take("**") ? 2 : take("*") ? 1 : 0;
        if (!(star === 1 && (is(",") || is(end)))) {
          const name = word();
          if (end === ")" && take(":")) value();
          out.push({ name, star, usual: take("=") ? value() : null });
        }
      }
      if (!is(end)) need(",");
    }
    return out;
  }

  // ---------- statements
  const ended = () => { if (now().kind === "line") at++; else if (now().kind !== "end") fail(); };
  function block() {
    need(":");
    if (now().kind !== "line") return simple();
    at++;
    if (now().kind !== "in") throw new PythonError("a block has to follow, and the next line is not indented", now().line);
    at++;
    const body = [];
    while (now().kind !== "out") body.push(...statement());
    at++;
    return body;
  }
  function simple() {
    const out = [];
    do { if (now().kind === "line") break; out.push(small()); } while (take(";"));
    ended();
    return out;
  }
  const dotted = () => { let name = word(); while (take(".")) name += "." + word(); return name; };
  function small() {
    const { line } = now(), plain = ["pass", "break", "continue"].find(take);
    if (plain) return node(plain, {}, line);
    if (take("return")) return node("return", { value: stops() ? null : values() }, line);
    if (take("del")) return node("do", { value: mix([values()], line) }, line);
    if (take("assert")) return node("do", { value: mix([values()], line) }, line);
    if (take("raise")) { const parts = stops() ? [] : [value()]; if (take("from")) parts.push(value()); return node("raise", { value: mix(parts, line) }, line); }
    if (take("global") || take("nonlocal")) { const names = [word()]; while (take(",")) names.push(word()); return node("outer", { names }, line); }
    if (take("import")) { const names = []; do { const module = dotted(); names.push({ module, as: take("as") ? word() : null }); } while (take(",")); return node("import", { names }, line); }
    if (take("from")) {
      let module = ""; while (is(".") || is("...")) module += list[at++].value;
      if (!is("import")) module += dotted();
      need("import");
      if (take("*")) return node("from", { module, names: null }, line);
      const open = take("("), names = [];
      do { if (open && is(")")) break; const name = word(); names.push({ name, as: take("as") ? word() : name }); } while (take(","));
      if (open) need(")");
      return node("from", { module, names }, line);
    }
    const first = values();
    if (now().kind === "op" && ASSIGNS.has(now().value)) { const plus = list[at++].value === "+="; const of = values(); return node("assign", { targets: [first], value: node(plus ? "plus" : "mix", plus ? { items: [first, of] } : { parts: [first, of] }, line) }, line); }
    if (take(":")) { value(); return take("=") ? node("assign", { targets: [first], value: values() }, line) : node("pass", {}, line); }
    const all = [first];
    while (take("=")) all.push(values());
    if (all.length === 1) return node("do", { value: first }, line);
    const last = all.pop();
    for (const target of all) assignable(target);
    return node("assign", { targets: all, value: last }, line);
  }
  function assignable(target) {
    if (target.t === "seq") target.items.forEach(assignable);
    else if (target.t === "star") assignable(target.of);
    else if (!["name", "attr", "index"].includes(target.t)) throw new PythonError("something that is no name stands left of “=”", target.line);
  }
  function statement() {
    const { line, kind } = now();
    if (kind === "in" || kind === "out") fail();
    if (take("if")) return [conditional(line)];
    if (take("while")) { const test = value(), body = block(); return [node("while", { test, body, other: take("else") ? block() : [] }, line)]; }
    if (take("try")) {
      const body = block(), handlers = [];
      while (take("except")) { take("*"); let name = null; if (!is(":")) { values(); if (take("as")) name = word(); } handlers.push({ name, body: block() }); }
      const other = take("else") ? block() : [], last = take("finally") ? block() : [];
      if (!handlers.length && !last.length) throw new PythonError("“try” has neither “except” nor “finally”", line);
      return [node("try", { body, handlers, other, last }, line)];
    }
    if (take("@")) { const by = value(); ended(); const [made] = statement(); if (!["def", "class"].includes(made?.t)) fail(); made.by ??= by; return [made]; } // by: the decorator that stands next to it
    const late = take("async");
    if (take("for")) { const target = values(() => binary(0)); need("in"); const of = values(), body = block(); return [node("for", { target, of, body, other: take("else") ? block() : [] }, line)]; }
    if (take("with")) {
      const items = [], group = is("(") && with_();
      if (group) need("(");
      do { if (group && is(")")) break; const of = value(); items.push({ of, as: take("as") ? binary(0) : null }); } while (take(","));
      if (group) need(")");
      return [node("with", { items, body: block() }, line)];
    }
    if (take("def")) { const name = word(); need("("); const params = parameters(")"); need(")"); if (take("->")) value(); return [node("def", { name, params, body: block() }, line)]; }
    if (late) fail();
    if (take("class")) { const name = word(); const bases = take("(") ? args() : []; return [node("class", { name, bases: bases.map((b) => b.value), body: block() }, line)]; }
    return simple();
  }
  /** with (a as b, c): the brackets belong to the statement when a colon follows them. */
  function with_() {
    let depth = 0, i = at;
    do { if ("([{".includes(list[i].value) && list[i].kind === "op") depth++; else if (")]}".includes(list[i].value) && list[i].kind === "op") depth--; i++; } while (depth);
    return list[i].kind === "op" && list[i].value === ":" && list.slice(at, i).some((t) => t.kind === "word" && t.value === "as");
  }
  function conditional(line) {
    const test = value(), body = block(), next = now().line;
    return node("if", { test, body, other: take("elif") ? [conditional(next)] : take("else") ? block() : [] }, line);
  }

  const body = [];
  while (now().kind !== "end") body.push(...statement());
  return body;
}

/** What everybody finds in Python without making it. Longer than what CircuitPython has: a name that is missing there is no reason for a false alarm. */
const GIVEN = new Set(("abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord " +
  "pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip NotImplemented Ellipsis").split(" "));
const ERRORS = /^__\w+__$|(?:Error|Exception|Warning|Interrupt|Exit|Iteration|Group)$/;

/** The names that a program reads and that nobody made, wherever in it: reading one of them stops it. → { missing: [{ name, line }], star: it makes or imports names that are not written there } */
export function missingNames(tree) {
  const made = new Set(), read = [];
  let star = false;
  const make = (target) => { if (target?.t === "name") made.add(target.name); else if (target?.t === "star") make(target.of); else if (target?.t === "seq") target.items.forEach(make); else look(target); };
  function look(v) {
    if (Array.isArray(v)) return v.forEach(look);
    if (!v || typeof v !== "object") return;
    switch (v.t) {
      case "name": read.push(v); if (v.name === "globals" || v.name === "exec") star = true; return; // these can make names
      case "assign": v.targets.forEach(make); look(v.value); return;
      case "for": make(v.target); break;
      case "with": v.items.forEach((item) => { look(item.of); make(item.as); }); look(v.body); return;
      case "walrus": case "def": case "class": made.add(v.name); break;
      case "import": v.names.forEach((n) => made.add(n.as ?? n.module.split(".")[0])); return;
      case "from": if (v.names) v.names.forEach((n) => made.add(n.as)); else star = true; return;
      case "try": v.handlers.forEach((h) => h.name && made.add(h.name)); break;
      case "comp": v.loops.forEach((l) => make(l.target)); break;
      default:
    }
    if (v.params) for (const p of v.params) made.add(p.name);
    for (const [key, one] of Object.entries(v)) if (key !== "target" && typeof one === "object") look(one);
  }
  look(tree);
  return { star, missing: read.filter(({ name }, i) => !made.has(name) && !GIVEN.has(name) && !ERRORS.test(name) && read.findIndex((r) => r.name === name) === i).map(({ name, line }) => ({ name, line })) };
}
