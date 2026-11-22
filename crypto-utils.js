/**
 * crypto-utils.js — Browser-side crypto for lxmusic-web-shell.
 * Ported 1:1 from lx-music-desktop source code. No external deps.
 *
 *  - MD5          (RFC 1321)          — wy/mg signing
 *  - AES-ECB      (Web Crypto CBC/0IV) — wy eapi (legacy)
 *  - wyEapi / mgCreateSignature
 *  - decodeQrc    (3DES-ECB + zlib)   — tx lyric
 *  - decodeKrc    (XOR + zlib)        — kg lyric
 *  - decryptMrc   (TEA + utf16le)     — mg lyric
 *
 * zlib inflate is done via the built-in DecompressionStream (Chrome 80+,
 * Firefox 113+, Safari 16.4+). No library bundled.
 */
(function () {
  'use strict';

  // ═══ MD5 (RFC 1321, verified) ═══════════════════════════════════════════
  const MD5_K = new Array(64);
  for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  const MD5_S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
                 5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
                 4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
                 6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];

  function md5(str) {
    const utf8 = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) utf8.push(c);
      else if (c < 2048) { utf8.push(192 | (c >> 6), 128 | (c & 63)); }
      else { utf8.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63)); }
    }
    const len = utf8.length;
    utf8.push(0x80);
    while (utf8.length % 64 !== 56) utf8.push(0);
    const bitLen = len * 8;
    utf8.push(bitLen & 0xff, (bitLen >>> 8) & 0xff, (bitLen >>> 16) & 0xff, (bitLen >>> 24) & 0xff, 0, 0, 0, 0);

    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let i = 0; i < utf8.length; i += 64) {
      const M = new Array(16);
      for (let j = 0; j < 16; j++)
        M[j] = utf8[i + j * 4] | (utf8[i + j * 4 + 1] << 8) | (utf8[i + j * 4 + 2] << 16) | (utf8[i + j * 4 + 3] << 24);
      let a = a0, b = b0, c = c0, d = d0;
      for (let j = 0; j < 64; j++) {
        let F, g;
        if (j < 16)     { F = (b & c) | (~b & d);      g = j; }
        else if (j < 32){ F = (d & b) | (~d & c);      g = (5 * j + 1) % 16; }
        else if (j < 48){ F = b ^ c ^ d;               g = (3 * j + 5) % 16; }
        else            { F = c ^ (b | ~d);            g = (7 * j) % 16; }
        const f = F + a + MD5_K[j] + M[g];
        const s = MD5_S[j];
        const tmp = d;
        d = c; c = b;
        b = (b + ((f << s) | (f >>> (32 - s)))) | 0;
        a = tmp;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    const toHex = v => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ((v >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
      return s;
    };
    return toHex(a0) + toHex(b0) + toHex(c0) + toHex(d0);
  }

  // ═══ helpers ═════════════════════════════════════════════════════════════
  function utf8Bytes(str) {
    return new TextEncoder().encode(str);
  }
  function hexToBytes(hex) {
    hex = hex.replace(/\s/g, '');
    const out = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToUtf8(bytes) {
    try { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); }
    catch { return Buffer ? Buffer.from(bytes).toString('utf8') : ''; }
  }

  // ── zlib inflate via DecompressionStream ──────────────────────────────────
  async function zlibInflate(bytes) {
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('deflate'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  // ═══ AES-ECB via Web Crypto (legacy wy eapi) ═══════════════════════════
  async function aesEcbEncrypt(plaintext, key) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-CBC' });
    const iv = new Uint8Array(16);
    const padLen = 16 - (plaintext.length % 16);
    const padded = new Uint8Array(plaintext.length + padLen);
    padded.set(plaintext);
    padded.fill(padLen, plaintext.length);
    const result = new Uint8Array(padded.length);
    for (let i = 0; i < padded.length; i += 16) {
      const block = padded.slice(i, i + 16);
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, block);
      result.set(new Uint8Array(encrypted), i);
    }
    return result;
  }
  function toHex(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
    return out;
  }

  // ═══ wy: eapi ═══════════════════════════════════════════════════════════
  const WY_EAPI_KEY = new Uint8Array([101,56,50,99,107,101,110,104,56,100,105,99,104,101,110,56]);
  async function wyEapi(url, data) {
    const text = typeof data === 'object' ? JSON.stringify(data) : data;
    const message = `nobody${url}use${text}md5forencrypt`;
    const digest = md5(message);
    const dataStr = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
    const encrypted = await aesEcbEncrypt(utf8Bytes(dataStr), WY_EAPI_KEY);
    return { params: toHex(encrypted).toUpperCase() };
  }

  // ═══ mg: createSignature ════════════════════════════════════════════════
  const MG_DEVICE_ID = '963B7AA0D21511ED807EE5846EC87D20';
  const MG_SIG_MD5 = '6cdc72a439cef99a3418d2a78aa28c73';
  function mgCreateSignature(time, str) {
    const signData = `${str}${MG_SIG_MD5}yyapp2d16148780a1dcc7408e06336b98cfd50${MG_DEVICE_ID}${time}`;
    return { sign: md5(signData), deviceId: MG_DEVICE_ID };
  }

  // ═══ tx: QRC lyric decode (3DES-ECB EDE3 + zlib inflate) ═════════════════
  // Ported from lx-music-desktop tx/qrcDecode.js (1:1, incl. non-standard S-box).
  const QRC_SBOX = [
    [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
    [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,15,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
    [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
    [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,10,13,8,9,4,5,11,12,7,2,14],
    [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
    [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
    [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
    [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
  ];
  const QRC_RND = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
  const QRC_PC = [56,48,40,32,24,16,8,0,57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35];
  const QRC_PD = [62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,60,52,44,36,28,20,12,4,27,19,11,3];
  const QRC_CP = [13,16,10,23,0,4,2,27,14,5,20,9,22,18,11,3,25,7,15,6,26,19,12,1,40,51,30,36,46,54,29,39,50,44,32,47,43,48,38,55,33,52,45,41,49,35,28,31];
  const qBit  = (a, b, c) => {
    const idx = ((b / 32) | 0) * 4 + 3 - (((b % 32) / 8) | 0);
    return ((((a[idx] >>> (7 - (b % 8))) & 1) << c) >>> 0);
  };
  const qBitR = (a, b, c) => (((a >>> (31 - b)) & 1) << c) >>> 0;
  const qBitL = (a, b, c) => (((((a << b) >>> 0) & 0x80000000) >>> c) >>> 0);
  const qSbit = a => (a & 32) | ((a & 31) >>> 1) | ((a & 1) << 4);
  const qIP = (in_) => {
    const s0 = (qBit(in_,57,31)|qBit(in_,49,30)|qBit(in_,41,29)|qBit(in_,33,28)|qBit(in_,25,27)|qBit(in_,17,26)|qBit(in_,9,25)|qBit(in_,1,24)|qBit(in_,59,23)|qBit(in_,51,22)|qBit(in_,43,21)|qBit(in_,35,20)|qBit(in_,27,19)|qBit(in_,19,18)|qBit(in_,11,17)|qBit(in_,3,16)|qBit(in_,61,15)|qBit(in_,53,14)|qBit(in_,45,13)|qBit(in_,37,12)|qBit(in_,29,11)|qBit(in_,21,10)|qBit(in_,13,9)|qBit(in_,5,8)|qBit(in_,63,7)|qBit(in_,55,6)|qBit(in_,47,5)|qBit(in_,39,4)|qBit(in_,31,3)|qBit(in_,23,2)|qBit(in_,15,1)|qBit(in_,7,0))>>>0;
    const s1 = (qBit(in_,56,31)|qBit(in_,48,30)|qBit(in_,40,29)|qBit(in_,32,28)|qBit(in_,24,27)|qBit(in_,16,26)|qBit(in_,8,25)|qBit(in_,0,24)|qBit(in_,58,23)|qBit(in_,50,22)|qBit(in_,42,21)|qBit(in_,34,20)|qBit(in_,26,19)|qBit(in_,18,18)|qBit(in_,10,17)|qBit(in_,2,16)|qBit(in_,60,15)|qBit(in_,52,14)|qBit(in_,44,13)|qBit(in_,36,12)|qBit(in_,28,11)|qBit(in_,20,10)|qBit(in_,12,9)|qBit(in_,4,8)|qBit(in_,62,7)|qBit(in_,54,6)|qBit(in_,46,5)|qBit(in_,38,4)|qBit(in_,30,3)|qBit(in_,22,2)|qBit(in_,14,1)|qBit(in_,6,0))>>>0;
    return [s0, s1];
  };
  const qIPinv = (s0, s1, out) => {
    out[3]=(qBitR(s1,7,7)|qBitR(s0,7,6)|qBitR(s1,15,5)|qBitR(s0,15,4)|qBitR(s1,23,3)|qBitR(s0,23,2)|qBitR(s1,31,1)|qBitR(s0,31,0))&0xff;
    out[2]=(qBitR(s1,6,7)|qBitR(s0,6,6)|qBitR(s1,14,5)|qBitR(s0,14,4)|qBitR(s1,22,3)|qBitR(s0,22,2)|qBitR(s1,30,1)|qBitR(s0,30,0))&0xff;
    out[1]=(qBitR(s1,5,7)|qBitR(s0,5,6)|qBitR(s1,13,5)|qBitR(s0,13,4)|qBitR(s1,21,3)|qBitR(s0,21,2)|qBitR(s1,29,1)|qBitR(s0,29,0))&0xff;
    out[0]=(qBitR(s1,4,7)|qBitR(s0,4,6)|qBitR(s1,12,5)|qBitR(s0,12,4)|qBitR(s1,20,3)|qBitR(s0,20,2)|qBitR(s1,28,1)|qBitR(s0,28,0))&0xff;
    out[7]=(qBitR(s1,3,7)|qBitR(s0,3,6)|qBitR(s1,11,5)|qBitR(s0,11,4)|qBitR(s1,19,3)|qBitR(s0,19,2)|qBitR(s1,27,1)|qBitR(s0,27,0))&0xff;
    out[6]=(qBitR(s1,2,7)|qBitR(s0,2,6)|qBitR(s1,10,5)|qBitR(s0,10,4)|qBitR(s1,18,3)|qBitR(s0,18,2)|qBitR(s1,26,1)|qBitR(s0,26,0))&0xff;
    out[5]=(qBitR(s1,1,7)|qBitR(s0,1,6)|qBitR(s1,9,5)|qBitR(s0,9,4)|qBitR(s1,17,3)|qBitR(s0,17,2)|qBitR(s1,25,1)|qBitR(s0,25,0))&0xff;
    out[4]=(qBitR(s1,0,7)|qBitR(s0,0,6)|qBitR(s1,8,5)|qBitR(s0,8,4)|qBitR(s1,16,3)|qBitR(s0,16,2)|qBitR(s1,24,1)|qBitR(s0,24,0))&0xff;
  };
  const qF = (state, key) => {
    const t1 = (qBitL(state,31,0)|(((state&0xF0000000)>>>0)>>>1)|qBitL(state,4,5)|qBitL(state,3,6)|(((state&0x0F000000)>>>0)>>>3)|qBitL(state,8,11)|qBitL(state,7,12)|(((state&0x00F00000)>>>0)>>>5)|qBitL(state,12,17)|qBitL(state,11,18)|(((state&0x000F0000)>>>0)>>>7)|qBitL(state,16,23))>>>0;
    const t2 = (qBitL(state,15,0)|((state&0x0000F000)<<15)>>>0|qBitL(state,20,5)|((state&0x00000F00)<<13)>>>0|qBitL(state,24,11)|((state&0x000000F0)<<11)>>>0|qBitL(state,28,17)|((state&0x0000000F)<<9)>>>0|qBitL(state,0,23))>>>0;
    const lg = [(t1>>>24)&0xff,(t1>>>16)&0xff,(t1>>>8)&0xff,(t2>>>24)&0xff,(t2>>>16)&0xff,(t2>>>8)&0xff];
    for (let i=0;i<6;i++) lg[i]^=key[i];
    let s = ((QRC_SBOX[0][qSbit(lg[0]>>>2)]<<28)|(QRC_SBOX[1][qSbit(((lg[0]&0x3)<<4)|(lg[1]>>>4))]<<24)|(QRC_SBOX[2][qSbit(((lg[1]&0xF)<<2)|(lg[2]>>>6))]<<20)|(QRC_SBOX[3][qSbit(lg[2]&0x3f)]<<16)|(QRC_SBOX[4][qSbit(lg[3]>>>2)]<<12)|(QRC_SBOX[5][qSbit(((lg[3]&0x3)<<4)|(lg[4]>>>4))]<<8)|(QRC_SBOX[6][qSbit(((lg[4]&0xF)<<2)|(lg[5]>>>6))]<<4)|QRC_SBOX[7][qSbit(lg[5]&0x3f)])>>>0;
    return (qBitL(s,15,0)|qBitL(s,6,1)|qBitL(s,19,2)|qBitL(s,20,3)|qBitL(s,28,4)|qBitL(s,11,5)|qBitL(s,27,6)|qBitL(s,16,7)|qBitL(s,0,8)|qBitL(s,14,9)|qBitL(s,22,10)|qBitL(s,25,11)|qBitL(s,4,12)|qBitL(s,17,13)|qBitL(s,30,14)|qBitL(s,9,15)|qBitL(s,1,16)|qBitL(s,7,17)|qBitL(s,23,18)|qBitL(s,13,19)|qBitL(s,31,20)|qBitL(s,26,21)|qBitL(s,2,22)|qBitL(s,8,23)|qBitL(s,18,24)|qBitL(s,12,25)|qBitL(s,29,26)|qBitL(s,5,27)|qBitL(s,21,28)|qBitL(s,10,29)|qBitL(s,3,30)|qBitL(s,24,31))>>>0;
  };
  const qDesCrypt = (input, sched, out) => {
    let [s0,s1] = qIP(input);
    for (let i=0;i<15;i++){ const p=s1; s1=(qF(s1,sched[i])^s0)>>>0; s0=p; }
    s0=(qF(s1,sched[15])^s0)>>>0;
    qIPinv(s0,s1,out);
  };
  const qKeySchedule = (key, mode) => {
    const sched = Array.from({length:16},()=>new Uint8Array(6));
    let c=0,d=0;
    for (let i=0;i<28;i++){ c=(c|qBit(key,QRC_PC[i],31-i))>>>0; d=(d|qBit(key,QRC_PD[i],31-i))>>>0; }
    for (let i=0;i<16;i++){
      c=(((c<<QRC_RND[i])>>>0)|(c>>>(28-QRC_RND[i])))&0xfffffff0;
      d=(((d<<QRC_RND[i])>>>0)|(d>>>(28-QRC_RND[i])))&0xfffffff0;
      const togen = mode === 0 ? 15 - i : i;
      for (let j = 0; j < 24; j++) sched[togen][(j / 8) | 0] |= qBitR(c, QRC_CP[j], 7 - (j % 8));
      for (let j = 24; j < 48; j++) sched[togen][(j / 8) | 0] |= qBitR(d, QRC_CP[j] - 27, 7 - (j % 8));
    }
    return sched;
  };
  const qTripleSetup = (key, mode) => {
    const DECRYPT=0;
    if (mode===DECRYPT) return [qKeySchedule(key.subarray(16,24),0), qKeySchedule(key.subarray(8,16),1), qKeySchedule(key.subarray(0,8),0)];
    return [qKeySchedule(key.subarray(0,8),1), qKeySchedule(key.subarray(8,16),0), qKeySchedule(key.subarray(16,24),1)];
  };
  const qTripleCrypt = (input, sched, out) => {
    const buf = new Uint8Array(8);
    qDesCrypt(input, sched[0], buf);
    qDesCrypt(buf, sched[1], out);
    qDesCrypt(out, sched[2], buf);
    out.set(buf);
  };
  const QRC_KEY = new Uint8Array([0x21,0x40,0x23,0x29,0x28,0x2a,0x24,0x25,0x31,0x32,0x33,0x5a,0x58,0x43,0x21,0x40,0x21,0x40,0x23,0x29,0x28,0x4e,0x48,0x4c]);
  async function decodeQrc(hexData) {
    if (!hexData || hexData.length % 2 !== 0) return '';
    const enc = hexToBytes(hexData);
    if (enc.length === 0) return '';
    const sched = qTripleSetup(QRC_KEY, 0);
    const block = new Uint8Array(8);
    for (let i = 0; i + 8 <= enc.length; i += 8) { qTripleCrypt(enc.subarray(i, i+8), sched, block); enc.set(block, i); }
    try { return bytesToUtf8(await zlibInflate(enc)); }
    catch { return ''; }
  }

  // ═══ kg: KRC lyric decode (XOR + zlib inflate + KRC time parse) ═════════
  const KRC_KEY = [0x40,0x47,0x61,0x77,0x5e,0x32,0x74,0x47,0x51,0x36,0x31,0x2d,0xce,0xd2,0x6e,0x69];
  async function decodeKrc(b64) {
    if (!b64 || !b64.length) return '';
    const buf = base64ToBytes(b64).subarray(4);
    for (let i = 0; i < buf.length; i++) buf[i] = buf[i] ^ KRC_KEY[i % 16];
    try {
      let str = bytesToUtf8(await zlibInflate(buf));
      str = str.replace(/\r/g, '');
      str = str.replace(/^.*\[id:\$\w+\]\n/, '');
      const trans = str.match(/\[language:([\w=\\/+]+)\]/);
      let rlyric, tlyric;
      if (trans) {
        str = str.replace(/\[language:[\w=\\/+]+\]\n/, '');
        let json;
        try { json = JSON.parse(bytesToUtf8(base64ToBytes(trans[1]))); } catch { json = null; }
        if (json) for (const item of (json.content || [])) {
          if (item.type === 0) rlyric = item.lyricContent;
          else if (item.type === 1) tlyric = item.lyricContent;
        }
      }
      let i = 0;
      const lxlyric = str.replace(/\[((\d+),\d+)\].*/g, (full) => {
        const m = full.match(/\[((\d+),\d+)\].*/);
        let time = parseInt(m[2], 10);
        const ms = (time % 1000).toString().padStart(3, '0');
        time = time / 1000;
        const mm = parseInt(time / 60).toString().padStart(2, '0');
        time %= 60;
        const ss = parseInt(time).toString().padStart(2, '0');
        const t = `${mm}:${ss}.${ms}`;
        if (rlyric) rlyric[i] = `[${t}]${(rlyric[i] || []).join('')}`;
        if (tlyric) tlyric[i] = `[${t}]${(tlyric[i] || []).join('')}`;
        i++;
        return full.replace(m[1], t);
      });
      const clean = lxlyric.replace(/<\d+,\d+>,\d+>/g, (m2) => m2.replace(/<(\d+,\d+),\d+>/, '<$1>')).replace(/<\d+,\d+>/g, '');
      return clean.replace(/[\u0000-\u001f]/g, '');
    } catch (e) { return ''; }
  }

  // ═══ mg: MRC lyric decode (TEA decrypt + utf16le) ════════════════════════
  const MRC_DELTA = 2654435769n;
  const MRC_MIN_LEN = 32;
  const MRC_KEY = [
    27303562373562475n, 18014862372307051n, 22799692160172081n, 34058940340699235n,
    30962724186095721n, 27303523720101991n, 27303523720101998n, 31244139033526382n,
    28992395054481524n,
  ];
  const MRC_MAX = 9223372036854775807n, MRC_MIN = -9223372036854775808n;
  const mrcToLong = (x) => {
    const n = typeof x === 'string' ? BigInt('0x' + x) : x;
    if (n > MRC_MAX) return mrcToLong(n - (1n << 64n));
    if (n < MRC_MIN) return mrcToLong(n + (1n << 64n));
    return n;
  };
  function mrcTeaDecrypt(data, key) {
    const length = data.length;
    if (length >= 1) {
      let j2 = data[0];
      let j3 = mrcToLong((6n + (52n / BigInt(length))) * MRC_DELTA);
      const lenB = BigInt(length);
      for (;;) {
        const j4 = j3;
        if (j4 === 0n) break;
        const j5 = mrcToLong(3n & mrcToLong(j4 >> 2n));
        let j6 = lenB;
        for (;;) {
          j6--;
          if (j6 > 0n) {
            const j7 = data[(j6 - 1n)];
            const idx = j6;
            j2 = mrcToLong(data[idx] - (mrcToLong(mrcToLong(j2 ^ j4) + mrcToLong(j7 ^ key[mrcToLong((3n & j6) ^ j5)])) ^ mrcToLong(mrcToLong(mrcToLong(j7 >> 5n) ^ mrcToLong(j2 << 2n)) + mrcToLong(mrcToLong(j2 >> 3n) ^ mrcToLong(j7 << 4n)))));
            data[idx] = j2;
          } else break;
        }
        const j8 = data[lenB - 1n];
        j2 = mrcToLong(data[0n] - mrcToLong(mrcToLong(mrcToLong(key[mrcToLong((j6 & 3n) ^ j5)] ^ j8) + mrcToLong(j2 ^ j4)) ^ mrcToLong(mrcToLong(mrcToLong(j8 >> 5n) ^ mrcToLong(j2 << 2n)) + mrcToLong(mrcToLong(j2 >> 3n) ^ mrcToLong(j8 << 4n)))));
        data[0n] = j2;
        j3 = mrcToLong(j4 - MRC_DELTA);
      }
    }
    return data;
  }
  function mrcLongArrToUtf16le(data) {
    const chars = [];
    for (const l of data) {
      let v = l;
      // 8 bytes little-endian → 4 uint16 (LE)
      for (let b = 0; b < 4; b++) {
        const byte = Number((v >> BigInt(b * 8)) & 0xFFn);
        chars.push((b % 2 === 0) ? byte : byte << 8);
      }
    }
    // chars[] holds 16-bit units; join via char codes
    let out = '';
    for (let i = 0; i < chars.length; i++) out += String.fromCharCode(chars[i] & 0xffff);
    return out;
  }
  function decryptMrc(hexData) {
    if (!hexData || hexData.length < MRC_MIN_LEN) return hexData || '';
    const longs = [];
    const raw = hexData.replace(/\s/g, '');
    for (let i = 0; i + 16 <= raw.length; i += 16) longs.push(mrcToLong(raw.substring(i, i + 16)));
    const dec = mrcTeaDecrypt(longs, MRC_KEY);
    let text = mrcLongArrToUtf16le(dec);
    // MRC format: [offset][ms]lines + <lyric><translation><roma> sections
    // Convert MRC to LRC-style [mm:ss] lines
    return text.replace(/\[(\d+),(\d+)\]/g, (_, a, b) => {
      const ms = parseInt(a, 10);
      const mm = String(Math.floor(ms / 60000)).padStart(2, '0');
      const ss = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
      return `[${mm}:${ss}]`;
    }).replace(/<\/?(lyric|translation|roma)>/g, '');
  }

  window.LX_CRYPTO = {
    md5, wyEapi, mgCreateSignature,
    decodeQrc, decodeKrc, decryptMrc,
    // internals exposed for testing
    _internal: { hexToBytes, base64ToBytes, zlibInflate, mrcTeaDecrypt, mrcLongArrToUtf16le },
  };
})();
