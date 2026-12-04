// Minimal Borsh decoder for Drift PerpMarket accounts.
// Zero dependencies: walks the layout in layout.js (generated from the official
// Drift IDL) over raw account bytes fetched via Solana JSON-RPC.
// Integers wider than 32 bits decode to BigInt; pubkeys decode to hex strings.

import { LAYOUT } from './layout.js';

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.off = 0;
  }
  u8() { const v = this.view.getUint8(this.off); this.off += 1; return v; }
  i8() { const v = this.view.getInt8(this.off); this.off += 1; return v; }
  u16() { const v = this.view.getUint16(this.off, true); this.off += 2; return v; }
  i16() { const v = this.view.getInt16(this.off, true); this.off += 2; return v; }
  u32() { const v = this.view.getUint32(this.off, true); this.off += 4; return v; }
  i32() { const v = this.view.getInt32(this.off, true); this.off += 4; return v; }
  f32() { const v = this.view.getFloat32(this.off, true); this.off += 4; return v; }
  f64() { const v = this.view.getFloat64(this.off, true); this.off += 8; return v; }
  u64() { const v = this.view.getBigUint64(this.off, true); this.off += 8; return v; }
  i64() { const v = this.view.getBigInt64(this.off, true); this.off += 8; return v; }
  u128() {
    const lo = this.u64(); const hi = this.u64();
    return (hi << 64n) | lo;
  }
  i128() {
    const lo = this.u64(); const hi = this.i64();
    return (hi << 64n) | lo;
  }
  bool() { return this.u8() !== 0; }
  pubkey() {
    let hex = '';
    for (let i = 0; i < 32; i++) hex += this.buf[this.off + i].toString(16).padStart(2, '0');
    this.off += 32;
    return hex;
  }
  bytes(n) { const b = this.buf.slice(this.off, this.off + n); this.off += n; return b; }
}

function decodeType(reader, type) {
  if (typeof type === 'string') {
    switch (type) {
      case 'u8': return reader.u8();
      case 'i8': return reader.i8();
      case 'u16': return reader.u16();
      case 'i16': return reader.i16();
      case 'u32': return reader.u32();
      case 'i32': return reader.i32();
      case 'u64': return reader.u64();
      case 'i64': return reader.i64();
      case 'u128': return reader.u128();
      case 'i128': return reader.i128();
      case 'bool': return reader.bool();
      case 'pubkey': return reader.pubkey();
      case 'publicKey': return reader.pubkey();
      case 'f32': return reader.f32();
      case 'f64': return reader.f64();
      default: throw new Error('unsupported primitive: ' + type);
    }
  }
  if (type.array) {
    const [elem, len] = type.array;
    if (elem === 'u8') return reader.bytes(len);
    const out = [];
    for (let i = 0; i < len; i++) out.push(decodeType(reader, elem));
    return out;
  }
  if (type.option) {
    const flag = reader.u8();
    return flag === 0 ? null : decodeType(reader, type.option);
  }
  if (type.vec) {
    const len = reader.u32();
    const out = [];
    for (let i = 0; i < len; i++) out.push(decodeType(reader, type.vec));
    return out;
  }
  if (type.defined) {
    const def = LAYOUT[type.defined];
    if (!def) throw new Error('missing layout for ' + type.defined);
    if (def.kind === 'enum') {
      const idx = reader.u8();
      const name = def.variants[idx];
      if (name === undefined) throw new Error('bad enum index ' + idx + ' for ' + type.defined);
      return name;
    }
    const obj = {};
    for (const [fieldName, fieldType] of def.fields) {
      obj[fieldName] = decodeType(reader, fieldType);
    }
    return obj;
  }
  throw new Error('unsupported type: ' + JSON.stringify(type));
}

// Decode a PerpMarket account. `data` is a Uint8Array including the 8-byte
// Anchor discriminator. Returns the decoded object (numbers as BigInt where
// the field is 64/128-bit).
export function decodePerpMarket(data) {
  const reader = new Reader(data);
  reader.off = 8; // skip discriminator
  return decodeType(reader, { defined: 'PerpMarket' });
}
