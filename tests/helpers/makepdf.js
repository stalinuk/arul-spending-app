// Builds a small text-only PDF for tests: pages of { x, y, text, size } using the built-in Helvetica font.
// With { password }, the PDF is protected with the standard 40-bit RC4 security handler (revision 2).
import { createHash } from 'node:crypto';

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest();
const padded = (pw) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);

function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

export function makePdf(pages, { password } = {}) {
  const esc = (s) => String(s).replace(/[\()]/g, (c) => `\${c}`);
  const id = md5(Buffer.from(JSON.stringify(pages)));
  let fileKey = null;
  let encrypt = null;
  if (password != null) {
    const P = -4;
    const O = rc4(md5(padded(password)).subarray(0, 5), padded(password));
    const p = Buffer.alloc(4); p.writeInt32LE(P);
    fileKey = md5(padded(password), O, p, id).subarray(0, 5);
    const U = rc4(fileKey, PAD);
    encrypt = `<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`;
  }
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const stream = (num, text) => {
    let data = Buffer.from(text, 'latin1');
    if (fileKey) data = rc4(md5(fileKey, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])).subarray(0, 10), data);
    return { dict: `<< /Length ${data.length} >>`, data };
  };
  const catalog = add(null);
  const pagesId = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const items of pages) {
    const content = items.map((t) => `BT /F1 ${t.size ?? 9} Tf ${t.x} ${t.y} Td (${esc(t.text)}) Tj ET`).join('\n');
    const c = add(stream(objs.length + 1, content));
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const enc = encrypt ? add(encrypt) : null;
  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let size = chunks[0].length;
  const offsets = [];
  const push = (b) => { chunks.push(b); size += b.length; };
  objs.forEach((body, i) => {
    offsets.push(size);
    if (typeof body === 'string') push(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1'));
    else { push(Buffer.from(`${i + 1} 0 obj\n${body.dict}\nstream\n`, 'latin1')); push(body.data); push(Buffer.from('\nendstream\nendobj\n', 'latin1')); }
  });
  const xref = size;
  const trailer = `<< /Size ${objs.length + 1} /Root ${catalog} 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]${enc ? ` /Encrypt ${enc} 0 R` : ''} >>`;
  push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n${trailer}\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  return new Uint8Array(Buffer.concat(chunks));
}
