// Fetch only the three backup/client executables from EDB's official archive.
// Avoids downloading pgAdmin and installing a service. No executable is run here.
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const url = 'https://get.enterprisedb.com/postgresql/postgresql-18.7-1-windows-x64-binaries.zip';
const bin = join(root, '.hosted-local/tools/embedded-pg/package/native/bin');
mkdirSync(bin, { recursive: true });
async function range(value) {
  const result = await fetch(url, { headers: { Range: `bytes=${value}` } });
  if (result.status !== 206) { await result.body?.cancel(); throw new Error('Official archive did not support bounded range download.'); }
  return Buffer.from(await result.arrayBuffer());
}
const tail = await range('-65536');
const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
if (end < 0) throw new Error('ZIP directory not found.');
const directorySize = tail.readUInt32LE(end + 12);
const directoryOffset = tail.readUInt32LE(end + 16);
const directory = await range(`${directoryOffset}-${directoryOffset + directorySize - 1}`);
const wanted = new Set(['pgsql/bin/pg_dump.exe', 'pgsql/bin/pg_restore.exe', 'pgsql/bin/psql.exe']);
const files = [];
for (let cursor = 0; cursor + 46 <= directory.length;) {
  if (directory.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Malformed ZIP directory.');
  const method = directory.readUInt16LE(cursor + 10);
  const compressedSize = directory.readUInt32LE(cursor + 20);
  const size = directory.readUInt32LE(cursor + 24);
  const nameLength = directory.readUInt16LE(cursor + 28);
  const extraLength = directory.readUInt16LE(cursor + 30);
  const commentLength = directory.readUInt16LE(cursor + 32);
  const offset = directory.readUInt32LE(cursor + 42);
  const name = directory.subarray(cursor + 46, cursor + 46 + nameLength).toString();
  cursor += 46 + nameLength + extraLength + commentLength;
  if (!wanted.has(name)) continue;
  const header = await range(`${offset}-${offset + 29}`);
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('Malformed ZIP entry.');
  const start = offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const compressed = await range(`${start}-${start + compressedSize - 1}`);
  const bytes = method === 8 ? inflateRawSync(compressed) : method === 0 ? compressed : undefined;
  if (!bytes || bytes.length !== size) throw new Error('ZIP content size mismatch.');
  const file = join(bin, name.split('/').at(-1));
  writeFileSync(file, bytes);
  files.push({ name, file, size, sha256: createHash('sha256').update(bytes).digest('hex') });
}
if (files.length !== wanted.size) throw new Error('Archive missing required tools.');
const evidence = { source: url, archiveDirectoryOffset: directoryOffset, files };
writeFileSync(join(root, 'docs/hosted-vercel/evidence/postgres-client-tools.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
