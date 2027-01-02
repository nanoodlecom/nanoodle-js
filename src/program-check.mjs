/**
 * What can be known of a board's program without running it: whether each pin that it opens is wired to something that
 * fits, whether it uses every wired pin, and whether its buttons have their pull-up. The wires come from the text of a
 * circuit (circuit-text.mjs). The program is CircuitPython, read by python-code.mjs. Its statements are followed here with
 * pins and devices as the only values that matter: calls of its own functions and classes are entered, both sides of a
 * condition are looked at, and a loop goes once over each thing it knows. Nothing is computed, and nothing is run.
 *
 * As in the circuit kit, a check that cannot be made is `null`, and that is no pass.
 */
import { readCircuit } from "./circuit-text.mjs";
import { NanoodleError } from "./errors.mjs";
import { missingNames, PythonError, readPython } from "./python-code.mjs";

const records = (list) => (Array.isArray(list) ? list : []).filter((v) => v && typeof v === "object");
const plain = (text) => String(text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const unique = (list) => [...new Set(list)];

// ---------- the modules. Names of pins from the pins.c of both boards, modules from CircuitPython's support matrix, 9.2
const SAME = { A0: "D0", A1: "D1", A2: "D2", A3: "D3", SDA: "D4", SCL: "D5", TX: "D6", RX: "D7", SCK: "D8", MISO: "D9", MOSI: "D10" };
const CHIPS = {
  RP2040: { test: /rp\W?2040/i, gpio: [26, 27, 28, 29, 6, 7, 0, 1, 2, 4, 3], own: ["LED", "LED_RED", "LED_GREEN", "LED_BLUE", "NEOPIXEL", "NEOPIXEL_POWER"],
    has: "_bleio aesio alarm audiopwmio bitmapfilter bitops countio floppyio i2ctarget imagecapture keypad_demux memorymap paralleldisplaybus qrio rotaryio rp2pio usb_cdc usb_hid usb_host usb_midi usb_video" },
  "ESP32-C3": { test: /esp\W?32\W?c3/i, gpio: [2, 3, 4, 5, 6, 7, 21, 20, 8, 9, 10], own: [], has: "canio dualbank espidf espnow ipaddress mdns ps2io socketpool ssl wifi" },
};
const COMMON = ("__future__ _asyncio _pixelmap adafruit_bus_device adafruit_pixelbuf analogbufio analogio array atexit audiobusio audiocore audiomixer audiomp3 binascii bitbangio bitmaptools board builtins busdisplay busio codeop collections digitalio displayio epaperdisplay errno " +
  "fontio fourwire framebufferio gc getpass gifio hashlib i2cdisplaybus io jpegio json keypad locale math max3421e microcontroller micropython msgpack neopixel_write nvm onewireio os pulseio pwmio rainbowio random re rgbmatrix rtc sdcardio select sharpdisplay storage struct supervisor " +
  "synthio sys terminalio tilepalettemapper time touchio traceback ulab usb vectorio warnings watchdog zlib").split(" ");
const INSTEAD = { neopixel: "neopixel_write can light such LEDs", asyncio: "a loop that looks at the clock does without it", adafruit_debouncer: "keypad.Keys, or a few lines with the clock, do the same" };

// ---------- the wires
const GROUND = /^(?:GND|GROUND|VSS|0V)$/i, SUPPLY = /^(?:V(?:CC|DD|BUS|USB|IN)?_?\d*(?:V\d*)?|\d+V\d*)$/i;
/** What a pin of a part is for, by its label. "in": the controller sends to it. "out": the controller listens to it. */
const SENDS = /^(?:OUT|DO|AO|DOUT|AOUT|INT|IRQ|ALERT|DRDY|DATAOUT|TXD?)\d*$/, HEARS = /^(?:IN|EN|ENABLE|PWM|DIR|STEP|TRIG|CS|RST|RESET|SHDN|SDMODE|SLEEP|RXD?)\d*$/;

/**
 * The module that runs the program, and what hangs on each of its pins.
 * @returns {{ ref: string, what: string, chip: string | null, pins: { pin: string, net: string, role: string, on: string, pressed?: string | null, pulled?: string }[] } | null} null when the board has no module whose pins are named D0, D1, …
 */
export function wiringOf(circuit) {
  const parts = records(circuit?.parts), nets = records(circuit?.nets).filter((n) => typeof n.name === "string" && Array.isArray(n.pins)).map((n) => ({ name: n.name, pins: n.pins.map((p) => { const [, ref, label] = /^([^.]*)\.?(.*)$/s.exec(String(p)); return { ref, label }; }) }));
  const what = new Map(parts.map((p) => [String(p.ref), [p.what, p.value].filter((v) => typeof v === "string").join(" ")])), described = new Map(parts.map((p) => [String(p.ref), [p.what, p.value, p.description].filter((v) => typeof v === "string").join(" ")]));
  const seatsOf = (p) => unique([String(p.ref), ...(Array.isArray(p.plugsInto) ? p.plugsInto.map(String) : [])]);
  const io = (p) => { const seats = seatsOf(p); return nets.flatMap((net) => net.pins.filter((q) => seats.includes(q.ref) && /^D\d+$/.test(plain(q.label))).map((q) => ({ pin: plain(q.label), net, ref: q.ref }))); };
  const brain = parts.filter((p) => p.plugsInto?.length || /\bxiao\b/i.test(what.get(String(p.ref)))).map((p) => ({ p, pins: io(p) })).find(({ pins }) => pins.length);
  if (!brain) return null;
  const seats = new Set(seatsOf(brain.p)), is = (ref, kind) => kind.test(what.get(ref) ?? "");
  const netOf = (ref, labels) => nets.find((n) => n.pins.some((q) => q.ref === ref && labels.test(q.label)));
  const level = (net) => (GROUND.test(net?.name) ? "low" : SUPPLY.test(net?.name ?? "") ? "high" : null);
  const labels = (ref) => nets.flatMap((n) => n.pins.filter((q) => q.ref === ref).map((q) => plain(q.label)));
  const plugged = (ref) => parts.find((p) => p !== brain.p && p.plugsInto?.includes?.(ref)), called = (ref) => { const guest = plugged(ref); return guest ? `${what.get(String(guest.ref))} (${guest.ref} in ${ref})` : `${ref}${what.get(ref) ? `, ${what.get(ref)}` : ""}`; };

  /** Everything on a net except where it came from. Resistors are looked through. */
  function ends(net, from, deep = 0) {
    return net.pins.filter((q) => q.ref !== from && !seats.has(q.ref)).flatMap(({ ref, label }) => {
      const name = plain(label);
      if (is(ref, /resistor/i)) {
        const far = nets.find((n) => n !== net && n.pins.some((q) => q.ref === ref));
        return !far ? [] : level(far) ? [{ pull: level(far) }] : deep < 3 ? ends(far, ref, deep + 1) : [];
      }
      if (is(ref, /capacitor|^diode|test ?point/i)) return [];
      if (/^(?:GATE|BASE)$/.test(name)) { const load = netOf(ref, /^(?:drain|collector)$/i); return [{ role: "drive", on: unique(load ? loads(load, ref) : []).join(", ") + ` through ${ref}${load ? `, wire ${load.name}` : ""}` }]; }
      if (/^(?:ANODE|CATHODE)$/.test(name) && is(ref, /\bLEDs?\b|light|lamp/i)) return [{ role: "drive", on: ref }];
      if (is(ref, /button|switch/i)) { const far = nets.find((n) => n !== net && n.pins.some((q) => q.ref === ref)); return [{ role: "button", on: ref, pressed: level(far) }]; }
      return [{ role: signal(ref, name), on: `${label} of ${called(ref)}` }];
    });
  }
  /** What a transistor switches. */
  const loads = (net, from, deep = 0) => net.pins.filter((q) => q.ref !== from && !is(q.ref, /capacitor|^diode/i)).flatMap(({ ref }) => {
    if (!is(ref, /resistor/i)) return [plugged(ref) ? called(ref) : ref];
    const far = nets.find((n) => n !== net && n.pins.some((q) => q.ref === ref));
    return far && !level(far) && deep < 3 ? loads(far, ref, deep + 1) : [];
  });
  function signal(ref, name) {
    const all = labels(ref), word = all.some((l) => /^(?:WS|LRC|LRCLK|LRCK|WCLK)$/.test(l));
    if (/^SDA\d*$/.test(name)) return "i2c data";
    if (/^SCL\d*$/.test(name)) return "i2c clock";
    if (/^(?:WS|LRC|LRCLK|LRCK|WCLK)$/.test(name)) return "i2s word";
    if (word) return /^(?:SCK|BCLK|CLK|BCK)$/.test(name) ? "i2s clock" : /^(?:SD|DIN|DATA|DOUT)$/.test(name) ? "i2s data" : "signal";
    if (/microphone/i.test(described.get(ref) ?? "")) { if (/^(?:CLK|SCK|CLOCK)$/.test(name)) return "pdm clock"; if (/^(?:DATA|DAT|DO|DOUT|SD)$/.test(name) && all.some((l) => /^(?:CLK|SCK|CLOCK)$/.test(l))) return "pdm data"; }
    if (/^(?:DIN|DI|DATAIN)$/.test(name) && /\bLEDs?\b|WS2812|SK6812|pixel/i.test(described.get(ref) ?? "")) return "led data";
    if (/servo/i.test(what.get(String(plugged(ref)?.ref)) ?? "")) return "drive";
    return SENDS.test(name) ? "listen" : HEARS.test(name) ? "drive" : "signal";
  }

  const order = ["button", "drive", "i2c data", "i2c clock", "i2s clock", "i2s word", "i2s data", "pdm clock", "pdm data", "led data", "listen", "signal"];
  const pins = brain.pins.map(({ pin, net, ref }) => {
    const found = ends(net, ref), all = found.filter((e) => e.role).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)), [first] = all;
    if (!first) return null;
    const mixed = all.some((e) => e.role !== first.role); // a light beside a button, for example: nobody here knows what is meant
    return { pin, net: net.name, role: mixed ? "signal" : first.role, on: unique(all.map((e) => e.on)).join(", "), ...(first.role === "button" && !mixed && { pressed: first.pressed, pulled: found.find((e) => e.pull)?.pull }) };
  }).filter(Boolean).sort((a, b) => a.pin.slice(1) - b.pin.slice(1));
  const said = what.get(String(brain.p.ref)), chip = Object.keys(CHIPS).find((name) => CHIPS[name].test.test(said)) ?? null;
  return { ref: String(brain.p.ref), what: said, chip, pins };
}

/** The board on the wire and what hangs on its pins, or an error before anything is paid for. */
export function boardOf(text) {
  const circuit = readCircuit(text);
  if (!circuit) throw new NanoodleError("the text on the circuit port is not a circuit. Wire the circuit output of a Circuit step there", { code: "invalid-input" });
  const wiring = wiringOf(circuit);
  if (!wiring?.pins.length) throw new NanoodleError("this circuit has no module that runs a program, such as a Seeed Studio XIAO, with something wired to its pins. There is nothing to write a program for", { code: "invalid-input" });
  return { circuit, wiring };
}

/** What a pin does on this board, in words for the model and for the person. */
export function pinWords({ role, on, pressed, pulled }) {
  switch (role) {
    case "drive": return `switches ${on}`;
    case "button": return `reads the button ${on}. Pressed it is ${pressed ?? "on a wire that the circuit does not explain"}${pulled ? `, and a resistor pulls it ${pulled === "high" ? "up" : "down"}` : ""}`;
    case "signal": return `goes to ${on}`;
    case "listen": return `listens to ${on}`;
    case "led data": return `sends colours to ${on}`;
    default: return `is the ${role.replace(/^(i2c|i2s|pdm)/, (m) => m.toUpperCase())} for ${on}`;
  }
}

// ---------- the program
/** What opens pins, and how: the arguments in their order. */
const OPENS = {
  "pwmio.PWMOut": [["pin", "pwm"]], "digitalio.DigitalInOut": [["pin", "digital"]], "analogio.AnalogIn": [["pin", "analog in"]], "analogbufio.BufferedIn": [["pin", "analog in"]], "analogio.AnalogOut": [["pin", "analog out"]],
  "audiobusio.PDMIn": [["clock_pin", "pdm clock"], ["data_pin", "pdm data"]], "audiobusio.I2SOut": [["bit_clock", "i2s clock"], ["word_select", "i2s word"], ["data", "i2s data"], ["main_clock", "other"]], "audiopwmio.PWMAudioOut": [["left_channel", "pwm"], ["right_channel", "pwm"]],
  "busio.I2C": [["scl", "i2c clock"], ["sda", "i2c data"]], "bitbangio.I2C": [["scl", "i2c clock"], ["sda", "i2c data"]], "busio.SPI": [["clock", "other"], ["MOSI", "other"], ["MISO", "other"]], "busio.UART": [["tx", "uart out"], ["rx", "uart in"]],
  "touchio.TouchIn": [["pin", "touch"]], "pulseio.PulseIn": [["pin", "pulse in"]], "pulseio.PulseOut": [["pin", "pwm"]], "countio.Counter": [["pin", "digital in"]], "rotaryio.IncrementalEncoder": [["pin_a", "digital in"], ["pin_b", "digital in"]], "neopixel.NeoPixel": [["pin", "led data"]],
};
const BOARD_BUSES = { "board.I2C": ["busio.I2C", "D5", "D4"], "board.STEMMA_I2C": ["busio.I2C", "D5", "D4"], "board.UART": ["busio.UART", "D6", "D7"], "board.SPI": ["busio.SPI", "D8", "D10", "D9"] };
const BUILTINS = new Set("range enumerate zip list tuple sorted reversed dict set iter map filter getattr setattr super print len int float str bool min max abs sum round isinstance type any all repr bytes bytearray memoryview open next hasattr id ord chr divmod pow object property staticmethod classmethod".split(" "));
/** How a pin that hangs on something may be used. What is in neither list nobody can judge here. */
const FITS = {
  drive: [["pwm", "digital out", "analog out", "uart out"], ["digital in", "analog in", "pdm clock", "pdm data", "i2c clock", "i2c data", "i2s clock", "i2s word", "i2s data", "touch", "pulse in", "led data", "keys", "uart in"]],
  button: [["digital in", "keys"], ["digital out", "pwm", "analog out", "pdm clock", "pdm data", "i2c clock", "i2c data", "i2s clock", "i2s word", "i2s data", "touch", "led data", "uart out", "uart in"]],
  listen: [["digital in", "analog in", "pulse in", "uart in"], ["digital out", "pwm", "analog out", "led data", "uart out", "i2c clock", "i2c data", "i2s clock", "i2s word", "i2s data", "pdm clock"]],
  "led data": [["led data"], ["digital out", "digital in", "pwm", "analog in", "touch", "keys", "i2c clock", "i2c data", "pdm clock", "pdm data", "i2s clock", "i2s word", "i2s data"]],
};
for (const exact of ["i2c data", "i2c clock", "i2s clock", "i2s word", "i2s data", "pdm clock", "pdm data"]) FITS[exact] = [[exact], ["pwm", "analog in", "analog out", "touch", "keys", "led data", "uart out", "uart in", "digital in", ...Object.values(OPENS).flat().map(([, how]) => how).filter((how) => how !== exact && /^(?:i2c|i2s|pdm)/.test(how))]];

const MOST_STEPS = 200_000, MOST_ITEMS = 64, MOST_KINDS = 16, DEEPEST = 12;
class TooLong extends Error {}
class Scope {
  constructor(up = null) { this.vars = new Map(); this.up = up; this.outer = new Set(); }
  find(name) { for (let s = this; s; s = s.up) if (s.vars.has(name)) return s.vars.get(name); return undefined; }
}
const isConst = (v) => v !== null && Object.hasOwn(v, "c");
const each = (v) => (v?.any ? v.any : [v]);
/** These values go where nobody here can follow them, so the devices among them may be read or set there. */
function letGo(values, deep = 0) {
  for (const v of values.flatMap(each)) {
    if (!v || deep > 4) continue;
    if (v.dev) v.touched = true;
    else if (v.seq) letGo(v.seq, deep + 1); else if (v.map) letGo([...v.map.values()], deep + 1); else if (v.attrs) letGo([...v.attrs.values()], deep + 1); else if (v.self) letGo([v.self], deep + 1);
  }
}
/** One of these values, whichever it is then. What is not known stays among them. */
function oneOf(values) {
  const all = new Map();
  for (const value of values) for (const v of each(value)) {
    const key = v === null ? "?" : v.pin ? "pin " + v.pin : isConst(v) ? typeof v.c + v.c : v.path ? "path " + v.path : v;
    if (!all.has(key)) all.set(key, v);
    if (all.size > MOST_KINDS) { letGo(values); return { any: [null, ...[...all.values()].slice(0, MOST_KINDS)] }; }
  }
  const [first = null] = all.values();
  return all.size > 1 ? { any: [...all.values()] } : first;
}
const join = (a, b) => oneOf([a, b]);

class Follower {
  constructor(tree, chip) {
    this.chip = chip; this.steps = 0; this.deep = 0; this.unsure = 0; this.idle = false;
    this.named = []; this.uses = []; this.imports = []; this.defs = []; this.entered = new Set(); this.names = new Map(); this.owners = new Map(); this.made = []; // the class of a method, and the objects of all classes
    this.top = new Scope();
    try {
      this.run(tree, this.top);
      this.idle = true; // what nobody calls, such as what is handed to a library
      for (const fn of this.defs) if (!this.entered.has(fn.def)) { const own = this.owners.get(fn.def), selves = own ? this.made.filter((m) => this.isA(m.of, own)) : []; this.enter(fn, selves.length ? [oneOf(selves)] : [], new Map()); }
    } catch (error) { if (!(error instanceof TooLong) && !(error instanceof RangeError)) throw error; this.cut = true; }
  }

  // ---------- statements. run() says whether a block surely ends early
  run(body, scope) { for (const s of body) if (this.step(s, scope)) return true; return false; }
  maybe(body, scope) { this.unsure++; try { return this.run(body, scope); } finally { this.unsure--; } }
  step(s, scope) {
    if (++this.steps > MOST_STEPS) throw new TooLong();
    switch (s.t) {
      case "do": this.eval(s.value, scope); return false;
      case "assign": { const value = this.eval(s.value, scope); for (const target of s.targets) this.assign(target, value, scope); return false; }
      case "return": scope.returns = scope.returns === undefined ? this.eval(s.value, scope) : join(scope.returns, this.eval(s.value, scope)); return true;
      case "raise": this.eval(s.value, scope); return true;
      case "break": case "continue": return true;
      case "outer": for (const name of s.names) scope.outer.add(name); return false;
      case "import": for (const { module, as } of s.names) { this.take(module, s.line); scope.vars.set(as ?? module.split(".")[0], { path: as ? module : module.split(".")[0] }); } return false;
      case "from":
        this.take(s.module, s.line);
        if (!s.names) { if (s.module === "board") this.star = true; return false; }
        for (const { name, as } of s.names) scope.vars.set(as, this.member(s.module, name, s.line));
        return false;
      case "def": { const fn = { def: s, scope: scope.owner ? scope.up : scope }; this.keep(fn); if (!(s.by?.t === "attr" && /^(?:setter|deleter)$/.test(s.by.name) && scope.vars.has(s.name))) this.set(s.name, { fn }, scope); return false; } // what changes a property does not replace what reads it
      case "class": { const body = new Scope(scope); body.owner = true; const made = { cls: s.name, bases: s.bases.map((b) => this.eval(b, scope)), body }; for (const d of s.body) if (d.t === "def") this.owners.set(d, made); this.run(s.body, body); this.set(s.name, made, scope); return false; }
      case "if": { this.eval(s.test, scope); const a = this.maybe(s.body, scope), b = this.maybe(s.other, scope); return a && b && s.other.length > 0; }
      case "while": this.eval(s.test, scope); this.run(s.body, scope); this.run(s.other, scope); return false;
      case "for": for (const item of this.items(this.eval(s.of, scope))) { this.assign(s.target, item, scope); this.run(s.body, scope); } this.run(s.other, scope); return false;
      case "try": {
        if (s.handlers.length) this.guarded = (this.guarded ?? 0) + 1;
        let ends; try { ends = this.run(s.body, scope); } finally { if (s.handlers.length) this.guarded--; }
        for (const h of s.handlers) { if (h.name) scope.vars.set(h.name, null); this.maybe(h.body, scope); }
        if (!ends) ends = this.run(s.other, scope);
        return this.run(s.last, scope) || ends && !s.handlers.length;
      }
      case "with": for (const { of, as } of s.items) { const value = this.eval(of, scope); if (as) this.assign(as, value, scope); } return this.run(s.body, scope);
      default: return false; // pass
    }
  }
  keep(fn) { if (!this.defs.some((d) => d.def === fn.def)) this.defs.push(fn); }
  isA(cls, kind) { return cls === kind || (cls?.bases ?? []).some((base) => each(base).some((b) => b && this.isA(b, kind))); }
  take(module, line) { if (!this.guarded && !this.idle) this.imports.push({ module, line }); }
  set(name, value, scope) {
    let to = scope;
    if (scope.outer.has(name)) { to = scope.up; while (to && !to.vars.has(name) && to.up) to = to.up; }
    to.vars.set(name, this.unsure && to.vars.has(name) ? join(to.vars.get(name), value) : value);
  }
  assign(target, value, scope) {
    if (target.t === "name") {
      this.set(target.name, value, scope);
      if (value?.pin && !this.names.has(value.pin)) this.names.set(value.pin, target.name);
    } else if (target.t === "star") this.assign(target.of, { seq: this.items(value) }, scope);
    else if (target.t === "seq") {
      const known = value?.seq, star = target.items.findIndex((t) => t.t === "star"), after = target.items.length - 1 - star;
      target.items.forEach((t, i) => this.assign(t, !known ? null : star >= 0 && i === star ? { seq: known.slice(star, known.length - after) } : (star >= 0 && i > star ? known[known.length - (target.items.length - i)] : known[i]) ?? null, scope));
    } else if (target.t === "attr") {
      for (const to of each(this.eval(target.of, scope))) {
        if (to?.attrs) to.attrs.set(target.name, this.unsure && to.attrs.has(target.name) ? join(to.attrs.get(target.name), value) : value);
        else if (to?.dev && target.name === "direction") to.ways.push(...each(value).map((v) => (/Direction\.INPUT$/.test(v?.path) ? "in" : /Direction\.OUTPUT$/.test(v?.path) ? "out" : null)));
        else if (to?.dev && target.name === "pull") this.pull(to, value);
        else { if (to?.dev) to.touched = true; letGo([value]); }
      }
    } else if (target.t === "index") {
      const into = this.eval(target.of, scope), key = this.eval(target.key, scope);
      if (into?.map && key && isConst(key)) into.map.set(key.c, value); else if (into?.map) into.map.set(Symbol("some"), value); else if (into?.seq) this.append(into, value); else letGo([value, ...each(into).filter((v) => v?.dev)]); // pixels[0] = a colour
    }
  }
  pull(dev, value) { dev.pulls.push(...each(value).map((v) => (/Pull\.UP$/.test(v?.path) ? "up" : /Pull\.DOWN$/.test(v?.path) ? "down" : v && isConst(v) && v.c === null ? "none" : null))); }
  append(list, value) { if (list.seq.length < MOST_ITEMS) list.seq.push(value); else list.seq[MOST_ITEMS - 1] = join(list.seq[MOST_ITEMS - 1], value); }

  // ---------- values: null is “not known”. { pin } { c: constant } { seq } { map } { path: a name in a library } { fn } { cls } { attrs: an object } { dev: an open device } { any: one of several }
  member(module, name, line) {
    if (module === "board") {
      if (Object.hasOwn(BOARD_BUSES, "board." + name)) return { path: "board." + name };
      const pin = SAME[name] ?? name;
      this.named.push({ pin, name, line, idle: this.idle });
      return { pin };
    }
    const gpio = module === "microcontroller.pin" && /^GPIO(\d+)$/.exec(name), at = gpio ? CHIPS[this.chip]?.gpio.indexOf(Number(gpio[1])) ?? -1 : -1;
    return at >= 0 ? this.member("board", "D" + at, line) : { path: module + "." + name };
  }
  items(value) {
    const all = each(value).flatMap((v) => (v?.seq ? v.seq : v?.map ? [...v.map.keys()].map((k) => (typeof k === "symbol" ? null : { c: k })) : [null]));
    return all.slice(0, MOST_ITEMS);
  }
  eval(v, scope) {
    if (v === null) return { c: null };
    if (++this.steps > MOST_STEPS) throw new TooLong();
    const all = (list) => { for (const one of list) this.eval(one, scope); return null; };
    switch (v.t) {
      case "const": return { c: v.value };
      case "name": {
        const found = scope.find(v.name);
        if (found !== undefined) return found;
        return this.star && /^(?:[AD]\d+|SDA|SCL|TX|RX|SCK|MOSI|MISO)$/.test(v.name) ? this.member("board", v.name, v.line) : BUILTINS.has(v.name) ? { path: v.name } : null;
      }
      case "walrus": { const value = this.eval(v.of, scope); this.set(v.name, value, scope); return value; }
      case "attr": return this.attr(this.eval(v.of, scope), v.name, v.line);
      case "index": return this.index(this.eval(v.of, scope), v.key, scope);
      case "seq": return { seq: v.items.flatMap((item) => (item.t === "star" ? this.items(this.eval(item.of, scope)) : [this.eval(item, scope)])).slice(0, MOST_ITEMS) };
      case "star": return this.eval(v.of, scope);
      case "known": return v.value;
      case "dict": {
        if (v.pairs.length && v.pairs.every((p) => !p.key)) { const sets = v.pairs.map((p) => this.eval(p.value, scope)); return sets.some((s) => s?.map) ? { map: new Map(sets.flatMap((s) => [...s?.map ?? []])) } : { seq: sets }; }
        const map = new Map();
        for (const { key, value } of v.pairs) { const k = key && this.eval(key, scope), is = this.eval(value, scope); if (!key) for (const [a, b] of is?.map ?? []) map.set(a, b); else map.set(k && isConst(k) ? k.c : Symbol("some"), is); }
        return { map };
      }
      case "comp": return this.comprehension(v, scope);
      case "lambda": { v.def ??= { params: v.params, body: [{ t: "return", value: v.body, line: v.line }], line: v.line }; const fn = { def: v.def, scope }; this.keep(fn); return { fn }; }
      case "either": this.eval(v.test, scope); return join(this.eval(v.yes, scope), this.eval(v.no, scope));
      case "any": return oneOf(v.items.map((one) => this.eval(one, scope)));
      case "plus": { const parts = v.items.map((one) => this.eval(one, scope)); if (parts.every((p) => p?.seq)) return { seq: parts.flatMap((p) => p.seq).slice(0, MOST_ITEMS) }; letGo(parts); return null; }
      case "slice": return all(v.parts);
      case "mix": {
        const parts = v.parts.map((one) => this.eval(one, scope)), list = parts.find((p) => p?.seq);
        if (list && parts.length === 2 && parts.some((p) => p === null || isConst(p) && typeof p.c === "number")) return { seq: list.seq }; // [x] * 3
        letGo(parts); return null;
      }
      case "call": return this.call(v, scope);
      default: return null;
    }
  }
  comprehension(v, scope) {
    const inner = new Scope(scope), out = v.key ? { map: new Map() } : { seq: [] };
    const loop = (i) => {
      if (i === v.loops.length) { const value = this.eval(v.item, inner); if (!v.key) this.append(out, value); else { const k = this.eval(v.key, inner); out.map.set(k && isConst(k) ? k.c : Symbol("some"), value); } return; }
      for (const item of this.items(this.eval(v.loops[i].of, inner))) { this.assign(v.loops[i].target, item, inner); for (const test of v.loops[i].tests) this.eval(test, inner); loop(i + 1); }
    };
    loop(0);
    return out;
  }
  attr(of, name, line) {
    if (of?.any) return oneOf(of.any.map((one) => this.attr(one, name, line)));
    if (!of) return null;
    if (of.path) return this.member(of.path, name, line);
    if (of.attrs) { if (of.attrs.has(name)) return of.attrs.get(name); const found = this.method(of.of, name); return !found?.fn ? found ?? null : found.fn.def.by?.name === "property" ? this.enter(found.fn, [of], new Map()) : { fn: found.fn, self: of }; }
    if (of.dev && !/^(?:direction|pull|deinit|switch_to_(?:in|out)put|__enter__|__exit__)$/.test(name)) of.touched = true; // its value, or something that it does
    if (of.cls) return this.method(of, name) ?? null;
    return of.seq || of.map || of.dev ? { method: name, self: of } : null;
  }
  method(cls, name) { if (cls?.body?.vars.has(name)) return cls.body.vars.get(name); for (const base of cls?.bases ?? []) { const found = this.method(base, name); if (found) return found; } return undefined; }
  index(of, key, scope) {
    const at = key.t === "slice" ? (this.eval(key, scope), null) : this.eval(key, scope);
    if (key.t === "slice") return of?.seq ? { seq: [...of.seq] } : null;
    return oneOf(each(of).map((v) => {
      if (v?.seq) return at && isConst(at) && Number.isInteger(at.c) ? v.seq.at(at.c) ?? null : oneOf(v.seq);
      if (v?.map) return at && isConst(at) && v.map.has(at.c) ? v.map.get(at.c) : oneOf(v.map.values());
      if (v?.dev) v.touched = true;
      return null;
    }));
  }

  // ---------- calls
  call(v, scope) {
    const to = this.eval(v.of, scope), list = [], named = new Map();
    for (const a of v.args) {
      const value = this.eval(a.value, scope);
      if (a.star === 1) list.push(...(value?.seq ?? [null])); else if (a.star === 2) { for (const [k, one] of value?.map ?? []) if (typeof k === "string") named.set(k, one); } else if (a.name) named.set(a.name, value); else list.push(value);
    }
    return oneOf(each(to).map((one) => this.ask(one, list, named, v.line, scope)));
  }
  ask(to, list, named, line, scope) {
    if (to?.fn) return this.enter(to.fn, to.self ? [to.self, ...list] : list, named);
    if (to?.cls) {
      const made = { attrs: new Map(), of: to }; this.made.push(made);
      const init = this.method(to, "__init__");
      if (init?.fn) this.enter(init.fn, [made, ...list], named); else this.hand([...list, ...named.values()], to.cls, line);
      return made;
    }
    if (to?.method) return this.builtin(to.self, to.method, list, named);
    if (to?.path) return this.library(to.path, list, named, line, scope);
    this.hand([...list, ...named.values()], "a function that could not be followed", line);
    return null;
  }
  /** A pin went somewhere that nobody here knows. */
  hand(values, where, line) { letGo(values); const look = (v, deep = 0) => { for (const one of each(v)) { if (++this.steps > MOST_STEPS) throw new TooLong(); if (one?.pin) this.use("other", one, line, { where }); else if (one?.seq && deep < 3) one.seq.forEach((x) => look(x, deep + 1)); else if (one?.map && deep < 3) for (const x of one.map.values()) look(x, deep + 1); } }; values.forEach((v) => look(v)); }
  enter(fn, list, named) {
    this.entered.add(fn.def);
    if (this.deep >= DEEPEST) { letGo([...list, ...named.values()]); return null; }
    const inner = new Scope(fn.scope), { params, body } = fn.def, given = [...list], was = this.unsure;
    for (const { name, star, usual } of params) {
      if (star === 1) inner.vars.set(name, { seq: given.splice(0) });
      else if (star === 2) inner.vars.set(name, { map: new Map(named) });
      else { const value = named.has(name) ? named.get(name) : given.length ? given.shift() : usual ? this.eval(usual, fn.scope) : null; named.delete(name); inner.vars.set(name, value); }
    }
    this.deep++; this.unsure = 0;
    try { this.run(body, inner); } finally { this.deep--; this.unsure = was; }
    return inner.returns === undefined ? null : inner.returns;
  }
  builtin(self, name, list, named) {
    if (self.dev) {
      if (name === "switch_to_input") { self.ways.push("in"); this.pull(self, named.get("pull") ?? list[0] ?? { c: null }); }
      if (name === "switch_to_output") { self.ways.push("out"); if (named.has("value") || list.length) self.touched = true; }
      return name === "__enter__" ? self : null;
    }
    if (self.seq) {
      if (name === "append" || name === "add") this.append(self, list[0] ?? null);
      else if (name === "insert") this.append(self, list[1] ?? null);
      else if (name === "extend") for (const v of this.items(list[0] ?? null)) this.append(self, v);
      else if (name === "pop") return oneOf(self.seq);
      else if (name === "copy") return { seq: [...self.seq] };
      return null;
    }
    const key = (k) => (typeof k === "symbol" ? null : { c: k });
    if (name === "items") return { seq: [...self.map].map(([k, v]) => ({ seq: [key(k), v] })) };
    if (name === "values") return { seq: [...self.map.values()] };
    if (name === "keys") return { seq: [...self.map.keys()].map(key) };
    if (name === "get" || name === "pop" || name === "setdefault") return list[0] && isConst(list[0]) && self.map.has(list[0].c) ? self.map.get(list[0].c) : oneOf([...self.map.values(), list[1] ?? null]);
    if (name === "update") for (const [k, v] of list[0]?.map ?? named) self.map.set(k, v);
    return null;
  }
  library(path, list, named, line, scope) {
    const items = (v) => this.items(v ?? null);
    switch (path) {
      case "range": { const n = list.map((v) => (v && isConst(v) ? v.c : NaN)), [from, to, by] = n.length > 1 ? [n[0], n[1], n[2] ?? 1] : [0, n[0], 1]; return [from, to, by].every(Number.isInteger) && by ? { seq: Array.from({ length: Math.min(MOST_ITEMS, Math.max(0, Math.ceil((to - from) / by))) }, (_, i) => ({ c: from + i * by })) } : { seq: [null] }; }
      case "enumerate": return { seq: items(list[0]).map((v, i) => ({ seq: [list[1] || named.size ? null : { c: i }, v] })) };
      case "zip": { const all = list.map(items); return { seq: Array.from({ length: Math.min(...all.map((l) => l.length)) || 0 }, (_, i) => ({ seq: all.map((l) => l[i]) })) }; }
      case "list": case "tuple": case "set": case "sorted": case "iter": return { seq: list.length ? items(list[0]) : [] };
      case "reversed": return { seq: items(list[0]).reverse() };
      case "dict": return { map: new Map([...items(list[0]).filter((p) => p?.seq?.length === 2).map(({ seq: [k, v] }) => [k && isConst(k) ? k.c : Symbol("some"), v]), ...list[0]?.map ?? [], ...named]) };
      case "map": return { seq: items(list[1]).map((v) => this.ask(list[0], [v], new Map(), line, scope)) };
      case "filter": return { seq: items(list[1]) };
      case "len": { const all = list[0]?.seq?.length ?? list[0]?.map?.size; return all !== undefined && all < MOST_ITEMS ? { c: all } : null; }
      case "getattr": return list[1] && isConst(list[1]) ? this.attr(list[0], String(list[1].c), line) : null;
      case "setattr": { const name = list[1] && isConst(list[1]) ? String(list[1].c) : ""; this.assign({ t: "attr", of: { t: "known", value: list[0] ?? null }, name }, list[2] ?? null, scope); return null; }
      case "super": { let s = scope; while (s && !s.vars.has("self")) s = s.up; const self = s?.vars.get("self"); return self?.of ? { attrs: self.attrs, of: { bases: self.of.bases, body: new Scope() } } : null; }
      default: if (BUILTINS.has(path)) { letGo([...list, ...named.values()]); return null; }
    }
    if (Object.hasOwn(BOARD_BUSES, path)) { const [opens, ...pins] = BOARD_BUSES[path]; return this.library(opens, pins.map((pin) => ({ pin })), new Map(), line, scope); }
    if (path === "neopixel_write.neopixel_write") { for (const dev of each(list[0] ?? named.get("digitalinout"))) if (dev?.dev) dev.colours = dev.touched = true; return null; }
    if (path === "keypad.Keys") {
      const at = named.get("value_when_pressed"), pull = named.get("pull");
      for (const pin of items(list[0] ?? named.get("pins"))) this.use("keys", pin, line, { pressed: at && isConst(at) && typeof at.c === "boolean" ? (at.c ? "high" : "low") : null, held: !pull ? true : isConst(pull) ? !!pull.c : null });
      return null;
    }
    const opens = Object.hasOwn(OPENS, path) && OPENS[path];
    if (!opens) { this.hand([...list, ...named.values()], path, line); return null; }
    const dev = { dev: path, ways: [], pulls: [] };
    opens.forEach(([name, how], i) => { const given = list.length > i || named.has(name); if (given) this.use(how, list[i] ?? named.get(name) ?? null, line, { dev }); });
    if (named.has("pull")) this.pull(dev, named.get("pull"));
    const level = named.get("duty_cycle") ?? (path === "pwmio.PWMOut" ? list[1] : undefined);
    if (level !== undefined && !(level && isConst(level) && !level.c)) dev.touched = true; // it starts with a level of its own. From 0 a light is still dark
    return dev;
  }
  use(how, value, line, more) {
    const all = each(value).filter((v) => !v || !isConst(v)); // a pin that may be None
    if (value && !all.length) return;
    const pins = unique(all.map((v) => v?.pin ?? null));
    this.uses.push({ how, line, pins, sure: pins.length === 1 && pins[0] !== null, lost: pins.includes(null), idle: this.idle, ...more });
  }
}

/** How a use reads after the whole program was seen: a pin that DigitalInOut opened is an input until something makes it an output. */
function howOf({ how, dev }) {
  if (how !== "digital") return [how];
  if (dev.colours) return ["led data"];
  return dev.ways.length ? unique(dev.ways.map((w) => (w ? "digital " + w : "other"))) : ["digital in"];
}
const HOW = { pwm: "a dimmed output", "digital out": "an output", "digital in": "an input", "analog in": "a measured voltage", "analog out": "a voltage that it makes", keys: "a key of keypad.Keys", "led data": "the data line of colour LEDs", touch: "a touch pad", "pulse in": "a pulse input", "uart out": "a serial output", "uart in": "a serial input", other: "something that this check does not know" };
const howWords = (how) => HOW[how] ?? how.replace(/^(i2c|i2s|pdm)/, (m) => m.toUpperCase());

/**
 * Read the program against the wires.
 * @returns {{ checks: Record<string, { ok: boolean | null, why: string }>, uses: string[] }} uses: a line for each pin that is used
 */
export function checkProgram(source, { ref, what, chip, pins }) {
  const checks = {}, set = (name, ok, why) => { checks[name] = { ok, why }; }, names = ["names", "modules", "pins", "uses", "every_pin", ...(pins.some((p) => p.role === "button") ? ["pull_ups"] : [])];
  let seen, unmade;
  try { const tree = readPython(source); unmade = missingNames(tree); seen = new Follower(tree, chip); } catch (error) {
    if (!(error instanceof PythonError) && !(error instanceof RangeError)) throw error;
    set("reads", false, error instanceof RangeError ? "the program is nested too deeply to be read" : `line ${error.line} cannot be read as CircuitPython: ${error.message}`);
    for (const name of names) set(name, null, "the program could not be read");
    return { checks, uses: [] };
  }
  set("reads", true, `all ${source.trimEnd().split("\n").length} lines can be read as CircuitPython`);
  const lacks = unmade.missing.map(({ name, line }) => `line ${line}: ${name} is used and never made`).join(". ");
  set("names", lacks ? (unmade.star ? null : false) : true, lacks ? lacks + (unmade.star ? ", unless “import *” or “globals” brings it" : "") : "every name that it uses is made somewhere");
  const wired = new Map(pins.map((p) => [p.pin, p])), module = CHIPS[chip], cut = seen.cut ? "the program is too long to be followed to its end" : "";
  const called = (pin) => `${pin}${seen.names.has(pin) ? ` (${seen.names.get(pin)})` : ""}`, at = ({ line }) => `line ${line}`;

  const foreign = unique(seen.imports.map(({ module: m }) => m.split(".")[0])).filter((m) => !COMMON.includes(m) && !(module ? module.has : Object.values(CHIPS).map((c) => c.has).join(" ")).split(" ").includes(m));
  set("modules", foreign.length ? false : true, foreign.length ? foreign.map((m) => `${m} does not come with CircuitPython${chip ? ` for the ${chip}` : ""}${INSTEAD[m] ? `. ${INSTEAD[m]}` : ""}`).join(". ") : "it imports only what comes with CircuitPython");

  // names of pins
  const wrong = [], open = [], known = new Set([...Array(11).keys()].map((i) => "D" + i));
  for (const { pin, name, line } of seen.named.filter((n, i, list) => list.findIndex((m) => m.pin === n.pin) === i)) {
    if (wired.has(pin) || module?.own.includes(pin)) continue;
    if (/^(?:board_id|__name__)$/.test(pin)) continue;
    if (!known.has(pin)) (chip ? wrong : open).push(`line ${line}: ${chip ? `the ${what || ref} has no pin board.${name}` : `nobody here knows whether ${what || ref} has a pin board.${name}`}`);
    else wrong.push(`line ${line}: nothing on this board hangs on ${called(pin)}`);
  }
  if (cut) open.push(cut);
  set("pins", wrong.length ? false : open.length ? null : true, [...wrong, ...open].join(". ") || `every pin that it names is wired: ${unique(seen.named.map((n) => n.pin)).filter((p) => wired.has(p)).map((p) => `${called(p)} on ${wired.get(p).net}`).join(", ") || "it names none"}`);

  // what it uses them for
  const clash = [], unclear = [], told = [];
  for (const use of seen.uses) {
    if (use.lost) { unclear.push(`${at(use)} opens a pin that could not be followed`); continue; }
    for (const pin of use.pins) {
      const p = wired.get(pin), hows = howOf(use);
      if (!p) continue; // said above, or a light on the module itself
      for (const how of hows) {
        const [good, bad] = FITS[p.role] ?? [[], []], line = `${at(use)}: ${called(pin)} is used as ${use.where ? `something for ${use.where}` : howWords(how)}, and it ${pinWords(p)}`;
        if (good.includes(how)) told.push(`${called(pin)}: ${howWords(how)}. It ${pinWords(p)}`);
        else if (bad.includes(how) && use.sure && hows.length === 1) clash.push(line);
        else unclear.push(`${line}. Only the data sheet says whether that fits`);
      }
    }
  }
  if (cut) unclear.push(cut);
  set("uses", clash.length ? false : unclear.length ? null : true, unique([...clash, ...unclear]).join(". ") || "each pin is used for what hangs on it");

  const touched = (pin, sure) => seen.uses.some((u) => u.pins.includes(pin) && (!sure || u.sure && !u.idle)), unused = pins.filter((p) => !touched(p.pin)), doubtful = pins.filter((p) => touched(p.pin) && !touched(p.pin, true));
  const lost = seen.uses.some((u) => u.lost) || cut;
  // To open a pin is not to use it: a light that nobody sets stays dark, and a button that nobody reads does nothing. What has no device here, such as keypad.Keys, is read by itself.
  const alone = pins.filter((p) => touched(p.pin) && seen.uses.every((u) => !u.pins.includes(p.pin) || u.dev && !u.dev.touched));
  const missing = [...unused.map((p) => `${p.pin} is wired and never used. It ${pinWords(p)}`), ...alone.map((p) => `${called(p.pin)} is opened and never ${/^(?:drive|led data)$/.test(p.role) ? "set" : "read"}. It ${pinWords(p)}`)];
  set("every_pin", missing.length ? (lost ? null : false) : doubtful.length ? null : true, [...missing, ...doubtful.filter((p) => !alone.includes(p)).map((p) => `nobody can tell from here whether ${p.pin} is really used. It ${pinWords(p)}`)].join(". ") || `all ${pins.length} wired pins are opened, and read or set somewhere`);

  const buttons = pins.filter((p) => p.role === "button");
  if (buttons.length) {
    const bad = [], maybe = [];
    for (const p of buttons) {
      const mine = seen.uses.filter((u) => u.pins.includes(p.pin) && (u.how === "keys" || howOf(u).includes("digital in"))), name = `${called(p.pin)}, the button ${p.on}`;
      if (!mine.length) { (lost ? maybe : bad).push(`${name}, is never read`); continue; }
      if (!p.pressed) { maybe.push(`${name}: the circuit does not say what it joins when it is pressed`); continue; }
      const need = p.pressed === "low" ? "up" : "down", helped = p.pulled === (need === "up" ? "high" : "low");
      for (const u of mine) {
        if (u.how === "keys") { if (u.pressed === null || u.held === null) maybe.push(`${at(u)}: keypad.Keys does not say how it reads ${name}`); else if (u.pressed !== p.pressed) bad.push(`${at(u)}: value_when_pressed is the wrong way round for ${name}. Pressed it is ${p.pressed}`); else if (!u.held && !helped) bad.push(`${at(u)}: nothing holds ${name} while it is not pressed. Leave pull at True`); continue; }
        const { pulls } = u.dev;
        if (pulls.includes(need)) continue;
        if (pulls.includes(need === "up" ? "down" : "up")) bad.push(`${at(u)}: ${name}, has digitalio.Pull.${need === "up" ? "DOWN" : "UP"}. Pressed it is ${p.pressed}, so it needs digitalio.Pull.${need.toUpperCase()}`);
        else if (helped) continue;
        else if (pulls.includes(null)) maybe.push(`${at(u)}: the pull of ${name}, could not be followed`);
        else bad.push(`${at(u)}: nothing holds ${name}, while it is not pressed. Set its pull to digitalio.Pull.${need.toUpperCase()}`);
      }
    }
    set("pull_ups", bad.length ? false : maybe.length ? null : true, [...bad, ...maybe].join(". ") || `${buttons.length === 1 ? "the button has" : `all ${buttons.length} buttons have`} something that holds ${buttons.length === 1 ? "it" : "them"} while nobody presses`);
  }
  return { checks, uses: unique(told) };
}
