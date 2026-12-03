// A PMTiles Source over a local file (Node), for the pmtiles library: random reads with a file handle.
import fs from 'node:fs';

export class FileSource {
  constructor(file) { this.file = file; this.fd = fs.openSync(file, 'r'); }
  getKey() { return this.file; }
  async getBytes(offset, length) {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = fs.readSync(this.fd, buf, got, length - got, offset + got);
      if (!n) break;
      got += n;
    }
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + got) };
  }
  close() { fs.closeSync(this.fd); }
}
