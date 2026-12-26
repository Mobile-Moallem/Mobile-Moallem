// Reads who sang a recording from the labels stored inside an audio file
// (MP3 ID3 tags, M4A/AAC iTunes tags, FLAC/Ogg/Opus comments), or from its file name.
// Works in the browser (globalThis.CantorTags) and in Node tests (import).
(function (root) {
  const MAX_NAME = 80;
  const JUNK = /^(?:unknown(?: artist)?|various(?: artists)?|artist|none|n\/?a|untitled|track \d+|\d+|-+|\?+)$/iu;

  function cleanCantorName(value) {
    let text = String(value ?? "").replace(/\0/gu, " ").replace(/[\u0000-\u001f\u007f]/gu, " ").normalize("NFC");
    text = text.split(/\s*(?:\/|;|\|)\s*/u)[0].replace(/\s+/gu, " ").trim();
    text = text.replace(/^(?:the\s+)?(?:cantor|mo['’]?allem|mu['’]?allim|m3allem|moallem)\b[\s.:_-]*/iu, "").trim();
    if (!text || JUNK.test(text) || !/\p{L}/u.test(text)) return "";
    return text.slice(0, MAX_NAME).trim();
  }

  const latin1 = bytes => { let out = ""; for (const b of bytes) out += String.fromCharCode(b); return out; };
  const decode = (bytes, label) => { try { return new TextDecoder(label).decode(bytes); } catch { return latin1(bytes); } };

  function decodeId3Text(bytes) {
    if (!bytes.length) return "";
    const encoding = bytes[0], body = bytes.subarray(1);
    if (encoding === 0) return latin1(body);
    if (encoding === 1) {
      if (body[0] === 0xfe && body[1] === 0xff) return decode(body.subarray(2), "utf-16be");
      if (body[0] === 0xff && body[1] === 0xfe) return decode(body.subarray(2), "utf-16le");
      return decode(body, "utf-16le");
    }
    if (encoding === 2) return decode(body, "utf-16be");
    return decode(body, "utf-8");
  }
  // TXXX holds "description\0value": split once on the encoding's terminator.
  function decodeTxxx(bytes) {
    const encoding = bytes[0], body = bytes.subarray(1), wide = encoding === 1 || encoding === 2;
    let end = -1;
    for (let i = 0; i + (wide ? 1 : 0) < body.length; i += wide ? 2 : 1) if (body[i] === 0 && (!wide || body[i + 1] === 0)) { end = i; break; }
    if (end < 0) return { description: "", value: "" };
    const rebuild = part => decodeId3Text(Uint8Array.of(encoding, ...part));
    let valueStart = end + (wide ? 2 : 1);
    return { description: rebuild(body.subarray(0, end)), value: rebuild(body.subarray(valueStart)) };
  }
  const synchsafe = (b, i) => (b[i] & 0x7f) << 21 | (b[i + 1] & 0x7f) << 14 | (b[i + 2] & 0x7f) << 7 | (b[i + 3] & 0x7f);

  function readId3v2(bytes) {
    if (bytes.length < 10 || latin1(bytes.subarray(0, 3)) !== "ID3") return null;
    const version = bytes[3], flags = bytes[5];
    if (version < 2 || version > 4) return null;
    const end = Math.min(bytes.length, 10 + synchsafe(bytes, 6));
    let offset = 10;
    if (flags & 0x40 && version >= 3) offset += version === 4 ? synchsafe(bytes, 10) : (bytes[10] << 24 | bytes[11] << 16 | bytes[12] << 8 | bytes[13]) + 4;
    const found = {};
    while (offset + (version === 2 ? 6 : 10) <= end) {
      const idLength = version === 2 ? 3 : 4;
      const id = latin1(bytes.subarray(offset, offset + idLength));
      if (!/^[A-Z0-9]+$/u.test(id)) break;
      const size = version === 2 ? bytes[offset + 3] << 16 | bytes[offset + 4] << 8 | bytes[offset + 5]
        : version === 4 ? synchsafe(bytes, offset + 4) : (bytes[offset + 4] << 24 | bytes[offset + 5] << 16 | bytes[offset + 6] << 8 | bytes[offset + 7]) >>> 0;
      const start = offset + (version === 2 ? 6 : 10);
      if (size <= 0 || start + size > end) break;
      const frame = bytes.subarray(start, start + size);
      if (id === "TXXX" || id === "TXX") {
        const { description, value } = decodeTxxx(frame);
        if (/cantor|singer|performer|reader|mo.?allem/iu.test(description) && !found.custom) found.custom = value;
      } else if (/^(?:TPE1|TP1)$/u.test(id)) found.artist ??= decodeId3Text(frame);
      else if (/^(?:TPE2|TP2)$/u.test(id)) found.albumArtist ??= decodeId3Text(frame);
      offset = start + size;
    }
    return found;
  }

  function readId3v1(bytes) {
    if (bytes.length < 128) return null;
    const tag = bytes.subarray(bytes.length - 128);
    if (latin1(tag.subarray(0, 3)) !== "TAG") return null;
    return { artist: decode(tag.subarray(33, 63), "windows-1252").replace(/\0.*$/su, "") };
  }

  // iTunes-style MP4 tags: ....©ART....data<type><locale><utf-8 text>
  function readMp4(bytes) {
    const found = {};
    for (const [name, field] of [[[0xa9, 0x41, 0x52, 0x54], "artist"], [[0x61, 0x41, 0x52, 0x54], "albumArtist"]]) {
      for (let i = 4; i + 24 < bytes.length; i++) {
        if (bytes[i] !== name[0] || bytes[i + 1] !== name[1] || bytes[i + 2] !== name[2] || bytes[i + 3] !== name[3]) continue;
        if (latin1(bytes.subarray(i + 8, i + 12)) !== "data") continue;
        const dataSize = (bytes[i + 4] << 24 | bytes[i + 5] << 16 | bytes[i + 6] << 8 | bytes[i + 7]) >>> 0;
        if (dataSize < 16 || i + 4 + dataSize > bytes.length) continue;
        found[field] = decode(bytes.subarray(i + 20, i + 4 + dataSize), "utf-8");
        break;
      }
    }
    return found.artist || found.albumArtist ? found : null;
  }

  // Vorbis comments (FLAC, Ogg Vorbis, Opus): <uint32 LE length>FIELD=value
  function readVorbis(bytes) {
    const found = {};
    const text = latin1(bytes);
    const pattern = /(CANTOR|PERFORMER|ALBUMARTIST|ALBUM ARTIST|ARTIST)=/giu;
    let match;
    while ((match = pattern.exec(text))) {
      const at = match.index;
      if (at < 4) continue;
      const length = (bytes[at - 4] | bytes[at - 3] << 8 | bytes[at - 2] << 16 | bytes[at - 1] << 24) >>> 0;
      if (length < match[0].length || length > 1000 || at + length > bytes.length) continue;
      const value = decode(bytes.subarray(at + match[0].length, at + length), "utf-8");
      const key = match[1].toUpperCase();
      const field = key === "CANTOR" || key === "PERFORMER" ? "custom" : key === "ARTIST" ? "artist" : "albumArtist";
      found[field] ??= value;
    }
    return found.custom || found.artist || found.albumArtist ? found : null;
  }

  function cantorFromFileName(fileName, knownCantors = []) {
    const plain = String(fileName || "").replace(/\.[a-z0-9]{2,5}$/iu, "").replace(/[_]+/gu, " ").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    for (const cantor of knownCantors) {
      const names = [cantor.name, ...(cantor.aliases || [])].filter(Boolean);
      if (names.some(name => plain.includes(String(name).replace(/[_]+/gu, " ").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase()))) return cantor.name;
    }
    return "";
  }

  // head: first bytes of the file; tail: last bytes (ID3v1 and moov-at-end MP4 live there).
  function readCantorTag({ head, tail, fileName = "", knownCantors = [] } = {}) {
    head = head ? new Uint8Array(head) : new Uint8Array(0);
    tail = tail ? new Uint8Array(tail) : head;
    const sources = [readId3v2(head), readMp4(head), readVorbis(head), readMp4(tail), readId3v1(tail)].filter(Boolean);
    for (const field of ["custom", "artist", "albumArtist"]) {
      for (const found of sources) {
        const name = cleanCantorName(found[field]);
        if (name) return { name, from: field === "custom" ? "cantor tag" : field === "artist" ? "artist tag" : "album artist tag" };
      }
    }
    const named = cantorFromFileName(fileName, knownCantors);
    return named ? { name: named, from: "file name" } : null;
  }

  async function readCantorFromFile(file, knownCantors = []) {
    if (!file?.slice) return null;
    try {
      const headSize = Math.min(file.size, 4_000_000), tailSize = Math.min(file.size, 1_000_000);
      const [head, tail] = await Promise.all([file.slice(0, headSize).arrayBuffer(), file.slice(file.size - tailSize).arrayBuffer()]);
      return readCantorTag({ head, tail, fileName: file.name, knownCantors });
    } catch { return null; }
  }

  // A catalog recording's address can name its cantor, e.g. .../Ibrahim_Ayad/Part_3/04.Gospel_Response.mp3
  function cantorFromUrl(url, knownCantors = []) {
    let path;
    try { path = decodeURIComponent(new URL(url, "https://local.invalid").pathname); } catch { return ""; }
    const folders = path.split("/").slice(0, -1).join("/").replace(/_/gu, " ").toLocaleLowerCase();
    for (const cantor of knownCantors) {
      const names = [cantor.name, ...(cantor.aliases || [])].filter(Boolean).map(name => String(name).replace(/_/gu, " ").toLocaleLowerCase());
      if (names.some(name => folders.includes(name))) return cantor.name;
    }
    return "";
  }

  // Use one spelling per cantor: "Farag Abdelmasseh" -> "Farag Abdelmessih" when the catalog lists it as another spelling.
  function canonicalCantor(name, knownCantors = []) {
    const plain = value => String(value).normalize("NFKD").replace(/\p{M}/gu, "").replace(/[_\s]+/gu, " ").trim().toLocaleLowerCase();
    const wanted = plain(name);
    return knownCantors.find(c => [c.name, ...(c.aliases || [])].some(n => plain(n) === wanted))?.name || name;
  }

  const api = { cleanCantorName, canonicalCantor, readCantorTag, readCantorFromFile, cantorFromFileName, cantorFromUrl };
  root.CantorTags = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
