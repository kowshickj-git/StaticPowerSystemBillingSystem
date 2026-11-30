// A small ZIP writer, so that making the Setup ZIP needs no other program. Its files open with
// Windows' own "Extract All". The same files always give the same ZIP.
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import zlib from 'node:zlib';

const TABLE = Int32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(data) {
  if (zlib.crc32) return zlib.crc32(data);
  let c = -1;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** entries: { name, file | data, store }. "store" keeps a file that is compressed already as it is. */
export function writeZip(target, entries, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const out = openSync(target, 'w');
  const directory = [];
  let at = 0;
  const write = (buffer) => {
    for (let done = 0; done < buffer.length;) done += writeSync(out, buffer, done, buffer.length - done);
    at += buffer.length;
  };
  try {
    for (const entry of entries) {
      const data = entry.data ?? readFileSync(entry.file);
      const packed = entry.store ? data : zlib.deflateRawSync(data, { level: 9 });
      const method = !entry.store && packed.length < data.length ? 8 : 0;
      const body = method ? packed : data;
      const name = Buffer.from(entry.name, 'utf8');
      // Version needed, flags (names are UTF-8), method, time, date, CRC and both sizes: the same in both places.
      const common = Buffer.alloc(26);
      common.writeUInt16LE(20, 0);
      common.writeUInt16LE(0x0800, 2);
      common.writeUInt16LE(method, 4);
      common.writeUInt16LE(time, 6);
      common.writeUInt16LE(date, 8);
      common.writeUInt32LE(crc32(data), 10);
      common.writeUInt32LE(body.length, 14);
      common.writeUInt32LE(data.length, 18);
      common.writeUInt16LE(name.length, 22);
      const start = at;
      if (start + body.length > 0xfffffffe) throw new Error('The ZIP would be larger than 4 GB.');
      write(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, name]));
      write(body);
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(0x20, 6);
      tail.writeUInt32LE(start, 10);
      directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, name]));
    }
    const start = at;
    const all = Buffer.concat(directory);
    write(all);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 0, 'latin1');
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(all.length, 12);
    end.writeUInt32LE(start, 16);
    write(end);
  } finally {
    closeSync(out);
  }
  return at;
}
