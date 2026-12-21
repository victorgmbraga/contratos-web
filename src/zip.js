// Contêiner ZIP32 para as partes do XLSX. Os nomes internos são ASCII, definidos pela aplicação.
// O limite da exportação é bem inferior a 4 GiB e a lista de partes é fixa.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
function header(length, signature) {
  const view = new DataView(new ArrayBuffer(length));
  view.setUint32(0, signature, true);
  return view;
}
export async function zip(files, signal) {
  const parts = [],
    directory = [];
  let offset = 0,
    total = 0;
  for (const [path, bytes] of Object.entries(files)) {
    signal.throwIfAborted();
    const name = new TextEncoder().encode(path);
    let body = bytes;
    if (typeof CompressionStream !== 'undefined') {
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        if (compressed.length < bytes.length) body = compressed;
      } catch {
        // Alguns navegadores oferecem apenas deflate com cabeçalho zlib. ZIP também aceita dados sem compressão.
      }
    }
    const local = header(30, 0x04034b50);
    local.setUint16(4, 20, true);
    local.setUint16(8, body === bytes ? 0 : 8, true);
    local.setUint16(12, 33, true); // 01/01/1980
    local.setUint32(14, crc32(bytes), true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, name.length, true);
    const entry = header(46, 0x02014b50);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    directory.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + body.length;
    total += 46 + name.length;
  }
  const end = header(22, 0x06054b50);
  end.setUint16(8, directory.length / 2, true);
  end.setUint16(10, directory.length / 2, true);
  end.setUint32(12, total, true);
  end.setUint32(16, offset, true);
  return [...parts, ...directory, new Uint8Array(end.buffer)];
}
