/** Turn English, score readouts and game controls into words with stress and
 * punctuation. Leave the original line alone for the on-screen caption. */
export function englishWords(spell, data, lexicon) {
  const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
  const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
  const digitNames = (digits) => [...digits].map((d) => small[+d]).join(" ");
  const number = (digits) => {
    const n = +digits;
    if (digits.length > 6 || /^0\d/.test(digits)) return digitNames(digits);
    if (n < 20) return small[n];
    const base = n < 100 ? 10 : n < 1000 ? 100 : 1000;
    const high = Math.floor(n / base);
    const word = base === 10 ? tens[high] : number(String(high)) + (base === 100 ? " hundred" : " thousand");
    return word + (n % base ? " " + number(String(n % base)) : "");
  };
  const ordinal = (_, digits) => number(digits).replace(/[a-z]+$/, (last) =>
    ({ one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" })[last]
    || last.replace(/y$/, "ie") + "th");
  // A game clock usually reports time left or a lap time. Keep leading
  // zeroes in codes, but never read a timer as "zero one zero five".
  function timer(_, hours, minutes, seconds) {
    const units = [[hours, "hour"], [minutes, "minute"], [seconds, "second"]];
    return units.filter(([value]) => +value > 0).map(([value, unit]) =>
      number(String(+value)) + " " + unit + (+value === 1 ? "" : "s")).join(" ") || "zero seconds";
  }
  // CMUdict lists the verb first in "lives". A score readout needs the
  // plural of "life". Resolve a few common game phrases from nearby words,
  // keeping word positions in the expanded line.
  const counts = new Set([...small, ...tens, "hundred", "thousand", "no", "more", "extra", "bonus", "remaining",
    "your", "our", "their", "my", "some", "many", "all", "few", "lost", "gain", "lose", "restore"]);
  function secondReading(word, before, after, earlier) {
    switch (word) {
      case "lives": return counts.has(before) || !before || /^(left|remaining|lost|saved)$/.test(after);
      case "live": return /^(i|we|you|they|to|can|will|still)$/.test(before) || /^(in|on|here|there|forever)$/.test(after);
      case "lead": return !/^(pipe|pipes|metal|ore|weight)$/.test(after);
      case "read": return !/^(already|just|last|have|has|had|you've|i've)$/.test(before);
      case "bow": case "bows": return !/^(down|before|to|your)$/.test(after) && !(before === "a" && earlier === "take");
      case "close": {
        // Adjectives end in S ("we're close", "a close call"). The
        // command and present-tense verb end in Z ("close the door").
        const near = /^(too|so|very|quite|really|stay|get|gets|getting|is|are|am|was|were|be|been|how|come|keep|we're|they're|you're|i'm|it's|that's|he's|she's|a|the)$/.test(before);
        return !near && after !== "to" && after !== "by";
      }
      case "use": return !/^(in|the|one|single|last|each|no|of)$/.test(before);
      case "record": case "records": return /^(new|high|best|the|a|your|my|his|her|world|personal|beat)$/.test(before) || !after;
      case "wind": return !/^(up|the|it|your|down)$/.test(after);
      case "wound": return after !== "up" && after !== "around";
    }
  }
  // Single letters on a controller are names, not consonants. The A in
  // "Press A" and the article in "Press a button" sound different.
  const letters = new Map(Object.entries({
    a: "ey", b: "b iy", c: "s iy", d: "d iy", e: "iy", f: "eh f", g: "jh iy", h: "ey ch", i: "ay",
    j: "jh ey", k: "k ey", l: "eh l", m: "eh m", n: "eh n", o: "ow", p: "p iy", q: "k y uw",
    r: "aa r", s: "eh s", t: "t iy", u: "y uw", v: "v iy", w: "d ah b ax l y uw", x: "eh k s", y: "w ay", z: "z iy",
  }).map(([key, sounds]) => [key, sounds.split(" ").map(phone => data.phones.indexOf(phone))]));
  function initial(name, before, after) {
    if (name.length !== 1) return;
    if (name.toLowerCase() === "a") {
      const key = /^(press|hold|tap|hit|push|release|use|select|key|button|letter|type|or|and)$/.test(before);
      const label = name === "A" && (key || before.length === 1 || after.length === 1
        || (!before && !after) || /^(key|button|or)$/.test(after));
      if (!label && !(key && after === "to")) return;
    }
    return letters.get(name.toLowerCase());
  }
  const cache = new Map();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_!$()*+,:;";
  const vowels = data.phones.flatMap((name, i) => /^[aeiou]/.test(name) ? [i] : []);
  const packed = lexicon.startsWith("~");
  const lex = new Map(), pairs = lexicon.slice(packed ? 1 : 0).split(" ");
  let word = "", phones = "";
  for (let i = 0; i < pairs.length; i += 2) {
    if (packed) {
      // Six bits encode how much of the previous spelling and pronunciation
      // this entry shares. The dictionary and word stresses stay lossless.
      const code = alphabet.indexOf(pairs[i][0]);
      if (code < 0 || code > 63 || (code >> 3) > word.length || (code & 7) > phones.length) {
        throw new Error("Invalid spelling prefix.");
      }
      word = word.slice(0, code >> 3) + pairs[i].slice(1);
      phones = phones.slice(0, code & 7) + pairs[i + 1];
      lex.set(word, phones);
    } else lex.set(pairs[i], pairs[i + 1]);
  }

  function guessed(ids) {
    const first = ids.find(id => vowels.includes(id) && data.phones[id] !== "ax");
    return ids.map((id, i) => [id, Number(i === ids.indexOf(first))]);
  }
  function pronounce(part) {
    if (!cache.has(part)) {
      const exact = lex.get(part);
      const score = exact ? Array.from(exact, symbol => {
        const index = alphabet.indexOf(symbol), shifted = index - data.phones.length;
        if (shifted < 0) return [index, 0];
        return [vowels[shifted % vowels.length], 1 + Math.floor(shifted / vowels.length)];
      }) : guessed(spell(part));
      if (cache.size >= 512) cache.delete(cache.keys().next().value);
      cache.set(part, score);
    }
    return cache.get(part);
  }
  function respell(text, pronunciations) {
    if (!pronunciations) return text;
    const rules = new Map(pronunciations.split("\n").map(row => row.split(" = ")));
    // Apply each rule once, before expanding controls such as XP. Bound the
    // extra work even for lines made entirely of repeated one-letter names.
    let remaining = 320;
    return text.replace(/\b[a-z]+(?:'[a-z]+)*\b/gi, word => {
      const reading = rules.get(word.toLowerCase());
      if (!reading || reading.length - word.length > remaining) return word;
      remaining -= Math.max(0, reading.length - word.length);
      return reading;
    });
  }
  return function tokenize(text, pronunciations) {
    const grouped = new Set();
    let extra = 0;
    const plain = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’‘]/g, "'");
    const spoken = respell(plain, pronunciations)
      .replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/(\d)%/g, "$1 percent")
      .replace(/\b(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)\b(?![:.]\d)/g, timer)
      .replace(/(\d)\.(\d+)/g, (_, d, tail) => d + " point " + digitNames(tail))
      .replace(/(^|\s)[-−](?=\d)/g, "$1minus ").replace(/\+(?=\d)/g, " plus ")
      .replace(/(\d+)(st|nd|rd|th)\b/gi, ordinal)
      .replace(/(\d)[x×](?![a-z])/gi, "$1 times ").replace(/(^|\s)[x×](?=\d)/gi, "$1times ")
      .replace(/(\d)\s*\/\s*(?=\d)/g, "$1 out of ")
      .replace(/\blvl\.?(?=\s*\d)/gi, "level ")
      .replace(/\bctrl\b/gi, "control").replace(/\besc\b/gi, "escape")
      .replace(/[a-z](?=\d)|\d(?=[a-z])/gi, "$& ") // F1, 3D, R2
      .replace(/\bwasd\b/gi, "W A S D")
      .replace(/\d+/g, number).replace(/ +([,!.?]|$)/g, "$1").replace(/ {2,}/g, " ").trim()
      .replace(/\b(?:XP|HP|MP|NPC|RPG|FPS|P[vV][PE]|DLC|VR|AR|AI|CPU|GPU|QTE|UI)\b/g, (name, index) => {
        // Spell out XP at normal speed. Leave more time around individual
        // button names so "press X or Y" doesn't run into a single word.
        for (let j = 0; j < name.length; j++) grouped.add(index + extra + 2 * j);
        extra += name.length - 1;
        return [...name.toUpperCase()].join(" ");
      });
    const words = [];
    const tokens = [...spoken.matchAll(/([a-z]+(?:'[a-z]+)*)[^a-z]*/gi)];
    let previous = "", earlier = "";
    for (const [i, token] of tokens.entries()) {
      const word = token[1].toLowerCase();
      const mark = token[0].match(/[.!?,;:–—]/)?.[0] || "";
      const next = mark ? "" : tokens[i + 1]?.[1].toLowerCase() || "";
      const letter = initial(token[1], previous, next);
      const key = letter && word !== "i" && !grouped.has(token.index);
      const nextKey = next.length === 1 && next !== "a" && next !== "i" && !grouped.has(tokens[i + 1].index);
      const alternate = letter ||
        (Object.hasOwn(data.alternate, word) && secondReading(word, previous, next, earlier) ? data.alternate[word] : null);
      earlier = mark ? "" : previous;
      previous = mark ? "" : word;
      const sounds = alternate ? guessed(alternate) : word.match(/.{1,24}/g).flatMap(pronounce);
      if (sounds.length) words.push({ index: token.index, word, sounds, mark, key, nextKey,
        // A controller label gets a little air. Read acronyms as one group.
        acronym: grouped.has(token.index),
      });
    }
    return { words, spoken };
  };
}
