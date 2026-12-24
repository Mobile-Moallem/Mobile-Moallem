// Coptic English: a Coptic word sounded out in English letters, following the usual church
// pronunciation (Ⲭⲉⲣⲉ → "Shere", ϯ → "ti", ⲟⲩ → "ou"). It is a starting point: editors can
// correct any word in a hymn's editor, and their version is shown instead.
// Library Coptic is stored in the ASCII Coptic font encoding (e.g. "]par;enoc" = ϯⲡⲁⲣⲑⲉⲛⲟⲥ);
// hymns marked unicode use real Coptic letters. Both are read here.
(() => {
  // ASCII font letters → letter names. Upper case gives capitals.
  const ascii = {
    a: "alpha", b: "vida", g: "gamma", d: "delta", e: "ei", z: "zita", y: "ita", ";": "thita", i: "iota",
    k: "kappa", l: "laula", m: "mi", n: "ni", "[": "exi", o: "o", p: "pi", r: "ro", c: "sima", t: "tav",
    u: "epsilon", v: "phi", ",": "khi", "\\": "epsi", w: "omega", s: "shai", f: "fai", q: "khai", h: "hori",
    j: "janja", x: "chima", "]": "ti",
    ":": "thita", "<": "khi", "{": "exi", "|": "epsi", "}": "ti"
  };
  const shifted = new Set([":", "<", "{", "|", "}"]);
  // Unicode Coptic → the same names.
  const unicode = {};
  const unicodeLetters = [["ⲁ", "alpha"], ["ⲃ", "vida"], ["ⲅ", "gamma"], ["ⲇ", "delta"], ["ⲉ", "ei"], ["ⲍ", "zita"], ["ⲏ", "ita"], ["ⲑ", "thita"], ["ⲓ", "iota"], ["ⲕ", "kappa"], ["ⲗ", "laula"], ["ⲙ", "mi"], ["ⲛ", "ni"], ["ⲝ", "exi"], ["ⲟ", "o"], ["ⲡ", "pi"], ["ⲣ", "ro"], ["ⲥ", "sima"], ["ⲧ", "tav"], ["ⲩ", "epsilon"], ["ⲫ", "phi"], ["ⲭ", "khi"], ["ⲯ", "epsi"], ["ⲱ", "omega"], ["ϣ", "shai"], ["ϥ", "fai"], ["ϧ", "khai"], ["ϩ", "hori"], ["ϫ", "janja"], ["ϭ", "chima"], ["ϯ", "ti"]];
  for (const [small, name] of unicodeLetters) { unicode[small] = name; unicode[small.toUpperCase()] = name; }
  // Bohairic capitals sit one code point below their small letters (U+2C80 pairs, U+03E2 pairs).
  for (const [small, name] of unicodeLetters) {
    const code = small.codePointAt(0);
    const capital = String.fromCodePoint(code - 1);
    if (/[\u2C80-\u2CE3\u03E2-\u03EF]/u.test(capital) && !(capital in unicode)) unicode[capital] = name;
  }
  const VOWELS = new Set(["alpha", "ei", "ita", "iota", "o", "epsilon", "omega"]);
  const FRONT = new Set(["ei", "ita", "iota", "epsilon"]);
  const SOUND = {
    alpha: "a", vida: "v", gamma: "g", delta: "d", ei: "e", zita: "z", ita: "i", thita: "th", iota: "i",
    kappa: "k", laula: "l", mi: "m", ni: "n", exi: "ks", o: "o", pi: "p", ro: "r", sima: "s", tav: "t",
    epsilon: "i", phi: "f", khi: "kh", epsi: "ps", omega: "o", shai: "sh", fai: "f", khai: "kh", hori: "h",
    janja: "j", chima: "ch", ti: "ti"
  };
  // Abbreviated holy names (written with a line over them), by their ASCII letters without the line.
  const NAMES = {
    "pna": "pnevma", "e;u": "ethowab", "poc": "Epshois", "pc": "Epshois", "ihc": "Iesous", "ic": "Iesous",
    "p,c": "Pikhristos", ",c": "Khristos", ",rc": "Khristos", "cwr": "Sotir", "vt": "Efnouti", "]": "ti",
    "mar": "Maria", "iyl": "Israel", "ilym": "Ierousalim", "kd": "24", "a": "1"
  };
  const NAME_LEADS = ["pen", "nte", "pi", "ni", "pe", "ne", "te", "py", "ny", "p", "n", "m", "e"];
  // A letter (or two) with a line over it is a number: ⲅ̅ = 3, ⲕ̅ⲇ̅ = 24.
  const NUMBER = { alpha: 1, vida: 2, gamma: 3, delta: 4, ei: 5, zita: 7, ita: 8, thita: 9, iota: 10, kappa: 20, laula: 30, mi: 40, ni: 50, exi: 60, o: 70, pi: 80, ro: 100, sima: 200, tav: 300 };
  // Split a word into letters, each { name, capital, jinkim, overline }.
  function letters(word) {
    const out = [];
    let jinkim = false;
    for (let i = 0; i < word.length; i++) {
      const char = word[i];
      if (char === "`" || char === "\u0300" || char === "\u0301") { jinkim = true; continue; }
      if (char === "=" || char === "\u0305" || char === "\u0304") continue;
      let name = null, capital = false;
      if (char in unicode) { name = unicode[char]; capital = char !== char.toLowerCase() || /[\u2C80-\u2CE2]/u.test(char) && (char.codePointAt(0) - 0x2C80) % 2 === 0 || /[\u03E2-\u03EE]/u.test(char) && (char.codePointAt(0) - 0x03E2) % 2 === 0; }
      else if (char.toLowerCase() in ascii || char in ascii) {
        name = ascii[char] || ascii[char.toLowerCase()];
        capital = shifted.has(char) || (char !== char.toLowerCase());
      }
      if (!name) continue;
      out.push({ name, capital, jinkim });
      jinkim = false;
    }
    return out;
  }

  function sound(list) {
    let text = "";
    for (let i = 0; i < list.length; i++) {
      const letter = list[i], next = list[i + 1], previous = list[i - 1];
      let part = SOUND[letter.name];
      // ⲟⲩ = ou; ⲁⲩ / ⲉⲩ = av / ev
      if (letter.name === "epsilon" && previous?.name === "o") part = "u";
      else if (letter.name === "epsilon" && (previous?.name === "alpha" || previous?.name === "ei")) part = next && VOWELS.has(next.name) ? "v" : "v";
      // Ⲭ before e, i, ee sounds "sh" (Ⲭⲉⲣⲉ = Shere); otherwise "kh".
      if (letter.name === "khi" && next && (next.name === "ei" || next.name === "iota")) part = "sh";
      // ⲅⲅ, ⲅⲕ, ⲅⲭ, ⲅⲝ: the first ⲅ is "n" (ⲁⲅⲅⲉⲗⲟⲥ = angelos).
      if (letter.name === "gamma" && next && ["gamma", "kappa", "khi", "exi"].includes(next.name)) part = "n";
      // ⲅ before e/i sounds soft in church use ("g" stays "g" for simplicity).
      // ⲓ between vowels or before a vowel at the start sounds like "y".
      if (letter.name === "iota" && next && VOWELS.has(next.name) && next.name !== "iota" && (!previous || VOWELS.has(previous.name))) part = "y";
      // A jinkim (`) on a consonant adds a short "e" before it (`ⲙ = em); on a vowel it is just stressed.
      if (letter.jinkim && !VOWELS.has(letter.name)) part = "e" + part;
      text += part;
    }
    return text;
  }

  const PUNCTUATION = /^[^A-Za-z\u2C80-\u2CFF\u03E2-\u03EF;,\\\[\]{}|<:`=]+|[^A-Za-z\u2C80-\u2CFF\u03E2-\u03EF;,\\\[\]{}|<:`=]+$/gu;
  function word(raw) {
    const cleaned = String(raw || "").replace(/@/gu, "").replace(/\.$/u, "").replace(PUNCTUATION, "");
    if (!cleaned) return "";
    const list = letters(cleaned);
    if (!list.length) return "";
    // Holy names written with a line over them (= in the ASCII text), on their own or after ⲡⲓ, ⲛⲓ, ⲡⲉⲛ, ⲙ̀…
    if (/[=\u0305\u0304]/u.test(cleaned)) {
      const plain = cleaned.replace(/[=`\u0305\u0304\u0300]/gu, "").toLowerCase();
      const named = rest => NAMES[rest] || (rest.length <= 2 && letters(rest).every(letter => NUMBER[letter.name]) ? String(letters(rest).reduce((sum, letter) => sum + NUMBER[letter.name], 0)) : null);
      if (named(plain)) return named(plain);
      for (const lead of NAME_LEADS) {
        if (!plain.startsWith(lead) || !named(plain.slice(lead.length))) continue;
        // The leading letters as written (with any jinkim), so ⲙ̀ⲡ̅ⲟ̅ⲥ̅ reads "em-Epshois".
        let taken = 0, cut = 0;
        while (cut < cleaned.length && taken < lead.length) { if (!/[=`\u0305\u0304\u0300]/u.test(cleaned[cut])) taken++; cut++; }
        return sound(letters(cleaned.slice(0, cut))) + "-" + named(plain.slice(lead.length));
      }
    }
    let text = sound(list);
    if (list[0].capital) text = text.charAt(0).toUpperCase() + text.slice(1);
    return text;
  }

  globalThis.CopticEnglish = { word, line: line => String(line || "").split(/\s+/u).filter(Boolean).map(word) };
})();
