// One causal token at a time. The same learned softmax chooses literal
// text (including the patch delimiters), copy positions and the end token.
// A copied scalar is opaque to the model. There is no patch template here.
const vector = (n) => new Float32Array(n);

function unpack(model) {
  const raw = atob(model.weights);
  const buf = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const little = new Uint8Array(new Int16Array([1]).buffer)[0] === 1;
  const read = (offset, n) => {
    if (little) return new Float32Array(buf, offset, n);
    const view = new DataView(buf, offset, 4 * n);
    return vector(n).map((_, i) => view.getFloat32(4 * i, true));
  };
  const arrays = {};
  for (const [name, [start, rows, cols]] of Object.entries(model.arrays)) {
    const data = read(start, rows);
    if (!cols) arrays[name] = data;
    else {
      const q = new Int8Array(buf, start + 4 * rows, rows * cols);
      const a = vector(q.length);
      for (let r = 0, j = 0; r < rows; r++) for (let c = 0; c < cols; c++, j++) a[j] = q[j] * data[r];
      arrays[name] = a;
    }
  }
  return arrays;
}
function linear(x, W, b) {
  const n = x.length,
    rows = W.length / n;
  const y = vector(rows);
  for (let i = 0, j = 0; i < rows; i++) {
    let sum = b ? b[i] : 0;
    for (let k = 0; k < n; k++) sum += x[k] * W[j++];
    y[i] = sum;
  }
  return y;
}
function layernorm(x, w, b) {
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= x.length;
  let variance = 0;
  for (let i = 0; i < x.length; i++) variance += (x[i] - mean) ** 2;
  const inv = 1 / Math.sqrt(variance / x.length + 1e-5),
    y = vector(x.length);
  for (let i = 0; i < x.length; i++) y[i] = (x[i] - mean) * inv * w[i] + b[i];
  return y;
}
function add(x, y) {
  for (let i = 0; i < x.length; i++) x[i] += y[i];
}
function block(params, i) {
  const w = (key) => params["blocks." + i + "." + key + ".weight"];
  const b = (key) => params["blocks." + i + "." + key + ".bias"];
  const aq = w("qkv"),
    proj = w("project"),
    u = w("up"),
    v = w("down"),
    bu = b("up"),
    bv = b("down");
  const nw = w("at_norm"),
    nb = b("at_norm"),
    fw = w("ff_norm"),
    fb = b("ff_norm");
  return (x, angle, cache, keep) => {
    const d = x.length,
      qkv = linear(layernorm(x, nw, nb), aq);
    for (let i = 0; i < d * 2; i += 2) {
      const a = qkv[i],
        b = qkv[i + 1],
        co = angle[i % 16],
        si = angle[(i % 16) + 1];
      qkv[i] = co * a - si * b;
      qkv[i + 1] = si * a + co * b;
    }
    if (keep) cache.push(qkv);
    const n = cache.length,
      scores = vector(n),
      attn = vector(d);
    for (let h = 0; h < d; h += 16) {
      let peak = -Infinity;
      for (let j = 0; j < n; j++) {
        const row = cache[j];
        let dot = 0;
        for (let k = h; k < h + 16; k++) dot += qkv[k] * row[d + k];
        scores[j] = dot * 0.25;
        peak = Math.max(peak, scores[j]);
      }
      let sum = 0;
      for (let j = 0; j < n; j++) sum += scores[j] = Math.exp(scores[j] - peak);
      for (let j = 0; j < n; j++) {
        const row = cache[j],
          weight = scores[j] / sum;
        for (let k = h; k < h + 16; k++) attn[k] += weight * row[2 * d + k];
      }
    }
    add(x, linear(attn, proj));
    const hidden = linear(layernorm(x, fw, fb), u, bu);
    for (let k = 0; k < hidden.length; k++) hidden[k] = Math.max(0, hidden[k]);
    add(x, linear(hidden, v, bv));
  };
}
function prompt(model, ids, plan, notes, pins) {
  const source = [],
    values = new Map();
  const put = (word, value) => {
    if (value !== undefined) values.set(source.length, value);
    source.push(ids.get(word) ?? ids.get("<unk>"));
  };
  put("<measured>");
  put("facing");
  put("<axis>", plan.facing);
  put("<reverse>", (plan.facing[0] === "+" ? "-" : "+") + plan.facing[1]);
  for (const field of model.fields.slice(1)) {
    const v = plan[field];
    if (!Number.isFinite(v)) throw Error("The measured plan is missing " + field + ".");
    put(field);
    put("<value>", v);
    put("<above>", Number((v + 2).toFixed(2)));
    put("<below>", Number((v - 2).toFixed(2)));
    put("<higher1>", Number((v + 1).toFixed(2)));
    put("<lower1>", Number((v - 1).toFixed(2)));
    put("<higher3>", Number((v + 3).toFixed(2)));
    put("<lower3>", Number((v - 3).toFixed(2)));
  }
  put("<notes>");
  const words = notes.toLowerCase().match(/[+-][xz]|\d+(?:\.\d+)?|[a-z]+|[,.:=%!?;]|\n/g) ?? [];
  for (const word of words) {
    if (/^[123]$/.test(word)) put(["", "one", "two", "three"][word]);
    else if (/^\d/.test(word)) put("<number>", Number(word));
    else if (/^[+-]/.test(word)) put("<direction>", word.toUpperCase());
    else put(word);
  }
  if (Object.keys(pins).length) {
    put("<pins>");
    for (const [key, value] of Object.entries(pins)) {
      put(key);
      put(key === "facing" ? "<direction>" : "<number>", value);
    }
  }
  if (source.length > model.source) throw Error("Shorten the fitting notes or use the joint controls.");
  return { source, values };
}
export function createEditor(model) {
  const params = unpack(model);
  const ids = new Map(model.vocab.map((word, i) => [word, i]));
  const len = model.source + model.tokens;
  const angles = Array.from({ length: len }, (_, p) =>
    vector(16).map((_, k) => {
      const a = p * Math.pow(10000, -Math.floor(k / 2) / 8);
      return k % 2 ? Math.sin(a) : Math.cos(a);
    }),
  );
  const layers = Array.from({ length: model.layers }, (_, i) => block(params, i));
  return (plan, notes = "", pins = {}) => {
    const { source, values } = prompt(model, ids, plan, notes, pins);
    const memory = layers.map(() => []),
      d = model.width;
    function encode(id, p) {
      const x = params["table.weight"].slice(id * d, (id + 1) * d);
      for (let i = 0; i < layers.length; i++) layers[i](x, angles[p], memory[i], id !== 0);
      return layernorm(x, params["norm.weight"], params["norm.bias"]);
    }
    const keys = vector(model.source * d);
    for (let i = 0; i < model.source; i++) keys.set(linear(encode(source[i] ?? 0, i), params["key.weight"]), i * d);
    let id = ids.get("<begin>"),
      diff = "",
      margin = Infinity;
    const trace = [];
    for (let step = 0; step < model.tokens; step++) {
      const x = encode(id, model.source + step);
      const literal = linear(x, params["generate.weight"], params["generate.bias"]);
      const pointer = linear(linear(x, params["query.weight"]), keys);
      let top = -Infinity,
        second = -Infinity,
        token = -1;
      for (let j = 0; j < literal.length + pointer.length; j++) {
        const score = j < literal.length ? literal[j] : pointer[j - literal.length] / Math.sqrt(d);
        if (score > top) {
          second = top;
          top = score;
          token = j;
        } else if (score > second) second = score;
      }
      margin = Math.min(margin, top - second);
      trace.push(token);
      if (token >= literal.length) {
        const at = token - literal.length;
        if (!values.has(at)) throw Error("The local model could not select a joint value. Try simpler fitting notes.");
        diff += String(values.get(at));
        id = ids.get("<copy>");
      } else if (model.patch[token] === "<end>") {
        return { diff, margin, trace };
      } else if (token >= 0) {
        diff += model.patch[token];
        id = model.vocab.length + token;
      } else throw Error("The local fit model could not read the measurements.");
    }
    throw Error("The local fit model did not complete its edit.");
  };
}
