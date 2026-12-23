import { Buffer } from 'node:buffer';
import { inflateSync } from 'node:zlib';

// Intake validation, not rendering: bounded syntax/metadata checks only. Unsupported
// structures fail closed. Never pass uploaded bytes to a general PDF/image decoder.
const MAX_PIXELS = 12_000_000;
const MAX_ITEMS = 4096;
const MAX_METADATA = 1024 * 1024;
const assert = (condition: unknown): void => { if (!condition) throw new Error('invalid_document'); };
const dimensions = (width: number, height: number) => width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= MAX_PIXELS;
function inflateBounded(data: Uint8Array, cap: number, allowTrailingWhitespace = false): Buffer {
  assert(Number.isSafeInteger(cap) && cap > 0);
  // node:zlib's info option returns this object; the Deno Node typings omit
  // its return overload. maxOutputLength is enforced inside the inflater.
  const result = inflateSync(data, {maxOutputLength: cap, info: true}) as unknown as {buffer: Buffer; engine: {bytesWritten: number}};
  if (result.engine.bytesWritten !== data.length) {
    assert(allowTrailingWhitespace && result.engine.bytesWritten < data.length);
    for (let i = result.engine.bytesWritten; i < data.length; i++) {
      const b = data[i];
      assert(b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x00);
    }
  }
  assert(result.buffer.length <= cap);
  return result.buffer;
}

export function validPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8, chunks = 0, metadata = 0, width = 0, height = 0, depth = 0, color = 0;
  let palette = false, endedData = false, compressedLength = 0;
  const data: Uint8Array[] = [];
  while (pos < bytes.length) {
    assert(++chunks <= MAX_ITEMS && pos + 12 <= bytes.length);
    const length = view.getUint32(pos), end = pos + 12 + length;
    assert(end <= bytes.length);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    assert(/^[A-Za-z]{4}$/.test(type));
    let crc = 0xffffffff;
    for (let i = pos + 4; i < end - 4; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    assert(((crc ^ 0xffffffff) >>> 0) === view.getUint32(end - 4));
    if (chunks === 1) {
      assert(type === 'IHDR' && length === 13);
      width = view.getUint32(pos + 8); height = view.getUint32(pos + 12);
      depth = bytes[pos + 16]; color = bytes[pos + 17];
      assert(dimensions(width, height));
      assert(({0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]} as Record<number,number[]>)[color]?.includes(depth));
      // Adam7 is deliberately unsupported: it needs separate pass accounting.
      assert(bytes[pos + 18] === 0 && bytes[pos + 19] === 0 && bytes[pos + 20] === 0);
    } else if (type === 'IDAT') {
      assert(!endedData && (color !== 3 || palette));
      data.push(bytes.subarray(pos + 8, end - 4)); compressedLength += length;
    } else if (type === 'IEND') {
      assert(length === 0 && end === bytes.length && compressedLength > 0);
      const channels = ({0:1,2:3,3:1,4:2,6:4} as Record<number,number>)[color];
      const row = Math.ceil(width * channels * depth / 8) + 1;
      const expected = row * height;
      // Exact output cap prevents bombs even when IHDR claims only one pixel.
      assert(expected <= 32 * 1024 * 1024);
      const inflated = inflateBounded(Buffer.concat(data, compressedLength), expected);
      assert(inflated.length === expected);
      for (let y = 0; y < height; y++) assert(inflated[y * row] <= 4);
      return true;
    } else {
      assert(type !== 'IHDR');
      if (data.length) endedData = true;
      metadata += length; assert(metadata <= MAX_METADATA);
      if (type === 'PLTE') { assert(!palette && !data.length && length > 0 && length <= 768 && length % 3 === 0 && color !== 0 && color !== 4 && (color !== 3 || length / 3 <= 2 ** depth)); palette = true; }
      else assert(type[0] === type[0].toLowerCase() && !['acTL', 'fcTL', 'fdAT'].includes(type)); // Unknown critical chunk / animation.
    }
    pos = end;
  }
  return false;
}

export function validJpeg(bytes: Uint8Array): boolean {
  let pos = 2, segments = 0, metadata = 0, components = 0, frame = false, progressive = false, scan = false, quantization = false, huffman = false;
  const ids = new Set<number>();
  while (pos < bytes.length) {
    assert(++segments <= MAX_ITEMS && bytes[pos++] === 255);
    while (bytes[pos] === 255) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9) return pos === bytes.length && frame && scan && quantization && huffman;
    assert(marker !== 0 && marker !== 0xd8 && !(marker >= 0xd0 && marker <= 0xd7) && pos + 2 <= bytes.length);
    const length = bytes[pos] * 256 + bytes[pos + 1], end = pos + length;
    assert(length >= 2 && end <= bytes.length);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      assert(!frame && length >= 11 && bytes[pos + 2] === 8);
      const height = bytes[pos + 3] * 256 + bytes[pos + 4], width = bytes[pos + 5] * 256 + bytes[pos + 6];
      components = bytes[pos + 7];
      assert(dimensions(width, height) && [1,3,4].includes(components) && length === 8 + 3 * components);
      for (let i = 0; i < components; i++) {
        const at = pos + 8 + i * 3, sampling = bytes[at + 1];
        assert(!ids.has(bytes[at]) && (sampling >> 4) >= 1 && (sampling >> 4) <= 4 && (sampling & 15) >= 1 && (sampling & 15) <= 4 && bytes[at + 2] <= 3);
        ids.add(bytes[at]);
      }
      frame = true; progressive = marker === 0xc2;
    } else if (marker === 0xdb) {
      let at = pos + 2;
      while (at < end) { const spec = bytes[at++]; assert((spec >> 4) <= 1 && (spec & 15) <= 3); at += 64 * ((spec >> 4) + 1); }
      assert(at === end && length > 2); quantization = true;
    } else if (marker === 0xc4) {
      let at = pos + 2;
      while (at < end) {
        const spec = bytes[at++]; assert((spec >> 4) <= 1 && (spec & 15) <= 3 && at + 16 <= end);
        let symbols = 0, slots = 1;
        for (let i = 0; i < 16; i++) { const count = bytes[at++]; symbols += count; slots = slots * 2 - count; assert(slots >= 0); }
        assert(symbols > 0 && symbols <= 256); at += symbols;
      }
      assert(at === end && length > 2); huffman = true;
    } else if (marker === 0xda) {
      assert(frame && quantization && huffman);
      const count = bytes[pos + 2]; assert(count > 0 && count <= components && length === 6 + count * 2);
      const scanIds = new Set<number>();
      for (let i = 0; i < count; i++) {
        const id = bytes[pos + 3 + i * 2], tables = bytes[pos + 4 + i * 2];
        assert(ids.has(id) && !scanIds.has(id) && (tables >> 4) <= 3 && (tables & 15) <= 3); scanIds.add(id);
      }
      const spectralStart = bytes[end - 3], spectralEnd = bytes[end - 2], approximation = bytes[end - 1];
      assert(spectralStart <= spectralEnd && spectralEnd <= 63 && (approximation >> 4) <= 13 && (approximation & 15) <= 13);
      if (!progressive) assert(spectralStart === 0 && spectralEnd === 63 && approximation === 0);
      else assert((spectralStart === 0 && spectralEnd === 0) || (spectralStart > 0 && count === 1));
      pos = end; let entropy = 0;
      while (pos < bytes.length) {
        if (bytes[pos] !== 255) { entropy++; pos++; continue; }
        const next = bytes[pos + 1];
        if (next === 0) { entropy++; pos += 2; }
        else if (next >= 0xd0 && next <= 0xd7) pos += 2;
        else break;
      }
      assert(entropy > 0); scan = true; continue;
    } else {
      assert((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe || marker === 0xdd);
      if (marker === 0xdd) assert(length === 4);
      metadata += length; assert(metadata <= MAX_METADATA);
    }
    pos = end;
  }
  return false;
}

type Value = number | string | null | Value[] | { [key: string]: Value };
type Dict = { [key: string]: Value };
const dictionary = (v: Value): Dict => { assert(v !== null && typeof v === 'object' && !Array.isArray(v)); return v as Dict; };
class PdfSyntax {
  pos = 0;
  constructor(readonly text: string, readonly budget: {remaining: number}) {}
  skipIgnored(): void {
    const start = this.pos;
    while (this.pos < this.text.length) {
      if (/\s|\0/.test(this.text[this.pos])) this.pos++;
      else if (this.text[this.pos] === '%') { while (this.pos < this.text.length && !/[\r\n]/.test(this.text[this.pos])) this.pos++; }
      else break;
    }
    this.budget.remaining -= this.pos - start;
    assert(this.budget.remaining >= 0);
  }
  eof(): boolean {
    this.skipIgnored();
    return this.pos >= this.text.length;
  }
  token(): string {
    this.skipIgnored();
    const at = this.pos, c = this.text[this.pos++];
    if (c === '(') {
      let depth = 1;
      while (depth && this.pos < this.text.length) {
        const ch = this.text[this.pos++];
        if (ch === '\\') this.pos++;
        else if (ch === '(') { depth++; assert(depth <= 24); }
        else if (ch === ')') depth--;
        assert(this.pos - at <= 65536);
      }
      assert(!depth);
    } else if ((c === '<' || c === '>') && this.text[this.pos] === c) this.pos++;
    else if (c === '<') { while (this.pos < this.text.length && this.text[this.pos] !== '>') { assert(/[\da-f\s]/i.test(this.text[this.pos++])); assert(this.pos - at <= 65536); } assert(this.text[this.pos++] === '>'); }
    else if (!'[]<>'.includes(c ?? '')) {
      while (this.pos < this.text.length && !/[\s\0()[\]<>/%]/.test(this.text[this.pos])) { this.pos++; assert(this.pos - at <= 1024); }
    }
    this.budget.remaining -= this.pos - at; assert(this.budget.remaining >= 0 && c !== undefined);
    return this.text.slice(at, this.pos);
  }
  peek(): string { const at = this.pos; const remaining = this.budget.remaining; const token = this.token(); this.pos = at; this.budget.remaining = remaining; return token; }
  value(depth = 0): Value {
    assert(depth <= 24); const t = this.token();
    if (t === '<<') {
      const result: Dict = Object.create(null); let count = 0;
      while (this.peek() !== '>>') { const key = this.token(); assert(key.startsWith('/') && ++count <= MAX_ITEMS); result[key] = this.value(depth + 1); }
      this.token(); return result;
    }
    if (t === '[') {
      const result: Value[] = [];
      while (this.peek() !== ']') { assert(result.length < MAX_ITEMS); result.push(this.value(depth + 1)); }
      this.token(); return result;
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t)) {
      const number = Number(t); assert(Number.isFinite(number));
      const saved = this.pos, savedBudget = this.budget.remaining;
      if (/^\d+$/.test(t) && !this.eof() && /^\d+$/.test(this.peek())) {
        const generation = this.token(); if (!this.eof() && this.peek() === 'R') { this.token(); return {ref: `${t} ${generation}`}; }
      }
      this.pos = saved; this.budget.remaining = savedBudget; return number;
    }
    assert(t.startsWith('/') || t.startsWith('(') || t.startsWith('<') || ['true','false','null'].includes(t));
    return t;
  }
}

const isFlateFilter = (filter: Value | undefined): boolean =>
  filter === '/FlateDecode' || (Array.isArray(filter) && filter.length === 1 && filter[0] === '/FlateDecode');

const decodeParamsOf = (raw: Value | undefined): Dict | null => {
  if (!raw || raw === 'null') return null;
  if (Array.isArray(raw)) {
    if (raw.length !== 1 || !raw[0] || raw[0] === 'null') return null;
    return dictionary(raw[0]);
  }
  return dictionary(raw);
};

export function validPdfStructure(bytes: Uint8Array): boolean {
  // Latin-1 preserves offsets, bounded by the caller's 15 MB raw cap.
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const budget = {remaining: MAX_METADATA};
  const parser = new PdfSyntax(text, budget);
  const objects = new Map<string, Value>();
  const objectStreams: {dict: Dict; data: Uint8Array}[] = [];
  let root: Value = null, xrefCount = 0, sawStartXref = false, hasEncrypt = false, objectCount = 0;
  while (!parser.eof()) {
    const token = parser.peek();
    if (token === 'xref') {
      parser.token();
      xrefCount++;
      while (parser.peek() !== 'trailer') {
        const first = Number(parser.token()), count = Number(parser.token());
        assert(Number.isSafeInteger(first) && first >= 0 && Number.isSafeInteger(count) && count >= 0 && count <= MAX_ITEMS);
        for (let i = 0; i < count; i++) {
          const offset = Number(parser.token()), generation = Number(parser.token()), kind = parser.token();
          assert(Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length && Number.isSafeInteger(generation) && ['n','f'].includes(kind));
        }
      }
      parser.token(); const trailer = dictionary(parser.value());
      if (trailer['/Encrypt']) hasEncrypt = true;
      if (trailer['/Root']) root = trailer['/Root'];
      continue;
    }
    if (token === 'startxref') {
      parser.token();
      const startxref = Number(parser.token());
      assert(Number.isSafeInteger(startxref) && startxref >= 0 && startxref < bytes.length);
      sawStartXref = true;
      continue;
    }
    assert(++objectCount <= MAX_ITEMS);
    const id = parser.token(), generation = parser.token();
    assert(/^\d+$/.test(id) && Number(id) > 0 && /^\d+$/.test(generation) && parser.token() === 'obj');
    const key = `${id} ${generation}`;
    const value = parser.peek() === 'endobj' ? null : parser.value();
    objects.set(key, value);
    if (parser.peek() === 'stream') {
      parser.token(); const dict = dictionary(value), lengthVal = dict['/Length'];
      while (text[parser.pos] === ' ') parser.pos++;
      if (text[parser.pos] === '\r') { parser.pos++; if (text[parser.pos] === '\n') parser.pos++; }
      else assert(text[parser.pos++] === '\n');
      let data: Uint8Array;
      if (typeof lengthVal === 'number' && Number.isSafeInteger(lengthVal) && lengthVal >= 0 && parser.pos + lengthVal <= bytes.length) {
        const end = parser.pos + lengthVal;
        data = bytes.subarray(parser.pos, end);
        parser.pos = end;
        if (parser.peek() !== 'endstream') {
          const fallbackEnd = text.indexOf('endstream', parser.pos);
          assert(fallbackEnd >= parser.pos);
          data = bytes.subarray(parser.pos - lengthVal, fallbackEnd);
          parser.pos = fallbackEnd;
        }
        assert(parser.token() === 'endstream');
      } else {
        // Indirect /Length N 0 R: scan to endstream within the already-bounded file.
        assert(lengthVal !== null && typeof lengthVal === 'object' && !Array.isArray(lengthVal) && typeof lengthVal.ref === 'string');
        const end = text.indexOf('endstream', parser.pos);
        assert(end >= parser.pos);
        let streamEnd = end;
        if (streamEnd > parser.pos && text[streamEnd - 1] === '\n') streamEnd--;
        if (streamEnd > parser.pos && text[streamEnd - 1] === '\r') streamEnd--;
        data = bytes.subarray(parser.pos, streamEnd);
        parser.pos = end;
        assert(parser.token() === 'endstream');
      }
      if (dict['/Type'] === '/ObjStm') objectStreams.push({dict, data});
      if (dict['/Type'] === '/XRef') {
        xrefCount++;
        if (dict['/Encrypt']) hasEncrypt = true;
        const size = dict['/Size'], widths = dict['/W'], indexes = dict['/Index'] ?? [0, size];
        assert(typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= MAX_ITEMS * 4);
        assert(Array.isArray(widths) && widths.length === 3 && widths.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 8));
        assert(Array.isArray(indexes) && indexes.length > 0 && indexes.length <= MAX_ITEMS && indexes.length % 2 === 0);
        let entries = 0;
        for (let i = 0; i < (indexes as Value[]).length; i += 2) {
          const start = (indexes as number[])[i], count = (indexes as number[])[i + 1];
          assert(Number.isSafeInteger(start) && Number.isSafeInteger(count) && start >= 0 && count >= 0 && start + count <= (size as number)); entries += count;
        }
        const row = (widths as number[]).reduce((sum, n) => sum + n, 0);
        assert(entries <= MAX_ITEMS * 4 && row > 0);
        const filter = dict['/Filter'];
        assert(!filter || isFlateFilter(filter));
        const dp = decodeParamsOf(dict['/DecodeParms']);
        const predictor = dp && typeof dp['/Predictor'] === 'number' ? dp['/Predictor'] : 1;
        const columns = dp && typeof dp['/Columns'] === 'number' ? dp['/Columns'] : row;
        assert(columns > 0 && columns <= 64);
        const expected = predictor >= 10 ? Math.ceil((entries * row) / columns) * (columns + 1) : entries * row;
        assert(expected <= MAX_METADATA);
        if (!hasEncrypt && expected > 0) {
          const decoded = filter ? inflateBounded(data, expected, true) : data;
          assert(decoded.length === expected);
          budget.remaining -= expected; assert(budget.remaining >= 0);
        }
        if (dict['/Root']) root = dict['/Root'];
      }
    }
    assert(parser.token() === 'endobj');
  }
  assert(xrefCount > 0 && sawStartXref && root !== null);
  let expanded = 0;
  for (const {dict, data} of objectStreams) {
    assert(!dict['/Filter'] || isFlateFilter(dict['/Filter']));
    const count = dict['/N'], first = dict['/First'];
    assert(typeof count === 'number' && Number.isSafeInteger(count) && count > 0 && objectCount + count <= MAX_ITEMS);
    assert(typeof first === 'number' && Number.isSafeInteger(first) && first > 0 && first <= 65536);
    let result: Buffer;
    try {
      const cap = Math.min(256 * 1024, MAX_METADATA - expanded);
      result = dict['/Filter'] ? inflateBounded(data, cap, true) : Buffer.from(data);
    } catch (error) {
      if (hasEncrypt) continue;
      throw error;
    }
    expanded += result.length;
    assert(expanded < MAX_METADATA && (first as number) < result.length);
    const contents = result.toString('latin1'), header = new PdfSyntax(contents.slice(0, first as number), budget);
    const entries: {id: string; offset: number}[] = [];
    for (let i = 0; i < (count as number); i++) {
      const id = header.token(), offset = Number(header.token());
      assert(/^\d+$/.test(id) && Number(id) > 0 && Number.isSafeInteger(offset) && offset >= 0 && (!i || offset > entries[i - 1].offset)); entries.push({id, offset});
    }
    assert(header.eof());
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i], begin = (first as number) + entry.offset, end = i + 1 < entries.length ? (first as number) + entries[i + 1].offset : contents.length;
      assert(begin < end && end <= contents.length);
      const syntax = new PdfSyntax(contents.slice(begin, end), budget), value = syntax.value();
      assert(syntax.eof());
      if (!objects.has(`${entry.id} 0`)) objects.set(`${entry.id} 0`, value);
      objectCount++;
    }
  }
  const deref = (value: Value): Value => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && typeof value.ref === 'string') {
      assert(objects.has(value.ref));
      return objects.get(value.ref)!;
    }
    return value;
  };
  const resolve = (value: Value): Dict => dictionary(deref(value));
  const rootRef = dictionary(root).ref;
  assert(typeof rootRef === 'string');
  if (hasEncrypt && !objects.has(rootRef)) return true;
  const catalog = resolve(root); assert(catalog['/Type'] === '/Catalog');
  if (hasEncrypt && !objects.has(dictionary(catalog['/Pages']).ref as string)) return true;
  const visited = new Set<string>(); let pages = 0;
  const walk = (ref: Value, media: Value, depth: number): number => {
    assert(depth <= 24); const key = dictionary(ref).ref as string; assert(!visited.has(key)); visited.add(key);
    const node = resolve(ref), rawBox = node['/MediaBox'] ?? media;
    if (node['/Type'] === '/Page') {
      const box = rawBox !== null ? deref(rawBox) : null;
      assert(Array.isArray(box) && box.length === 4 && box.every(n => typeof n === 'number' && Number.isFinite(n)));
      const coords = box as number[];
      const w = Math.abs(coords[2] - coords[0]), h = Math.abs(coords[3] - coords[1]);
      assert(w > 0 && h > 0 && w <= 14400 && h <= 14400);
      assert(++pages <= 1000); return 1;
    }
    const kids = deref(node['/Kids']);
    assert(node['/Type'] === '/Pages' && Array.isArray(kids));
    let total = 0; for (const child of kids as Value[]) total += walk(child, rawBox, depth + 1);
    assert(total > 0 && (node['/Count'] === undefined || node['/Count'] === total)); return total;
  };
  walk(catalog['/Pages'], null, 0);
  return pages > 0;
}
