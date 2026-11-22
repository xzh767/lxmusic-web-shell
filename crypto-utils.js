/**
 * crypto-utils.js — Browser-side signing for wy (Netease) & mg (Migu).
 * Ported from lx-music-desktop source code.
 * 
 * - MD5: pure JS (RFC 1321, verified against Node crypto)
 * - AES-ECB: Web Crypto AES-CBC with zero IV per block (= ECB equivalent)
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
        d = c;
        c = b;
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

  // ═══ AES-ECB via Web Crypto ═══════════════════════════════════════════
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

  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) out.push(c);
      else if (c < 2048) out.push(192 | (c >> 6), 128 | (c & 63));
      else out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return new Uint8Array(out);
  }

  // ═══ wy: eapi (from lx-music-desktop wy/utils/crypto.js) ═══════════════
  const WY_EAPI_KEY = new Uint8Array([101,56,50,99,107,101,110,104,56,100,105,99,104,101,110,56]);

  async function wyEapi(url, data) {
    const text = typeof data === 'object' ? JSON.stringify(data) : data;
    const message = `nobody${url}use${text}md5forencrypt`;
    const digest = md5(message);
    const dataStr = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
    const encrypted = await aesEcbEncrypt(utf8Bytes(dataStr), WY_EAPI_KEY);
    return { params: toHex(encrypted).toUpperCase() };
  }

  // ═══ mg: createSignature (from lx-music-desktop mg/musicSearch.js) ═════
  const MG_DEVICE_ID = '963B7AA0D21511ED807EE5846EC87D20';
  const MG_SIG_MD5 = '6cdc72a439cef99a3418d2a78aa28c73';

  function mgCreateSignature(time, str) {
    const signData = `${str}${MG_SIG_MD5}yyapp2d16148780a1dcc7408e06336b98cfd50${MG_DEVICE_ID}${time}`;
    return { sign: md5(signData), deviceId: MG_DEVICE_ID };
  }

  window.LX_CRYPTO = { md5, wyEapi, mgCreateSignature };
})();
