// Packs the Claude skill (SKILL.md and the quiz widget) into dist/quiz-sheet.zip,
// the file to upload in Claude's settings. The widget is copied from widget/ so it has one source.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = new URL('../', import.meta.url);
export const skillName = 'quiz-sheet';

export function skillEntries() {
  return [
    [skillName + '/SKILL.md', readFileSync(new URL('skill/' + skillName + '/SKILL.md', root))],
    [skillName + '/quiz-widget.html', readFileSync(new URL('widget/quiz-widget.html', root))],
  ];
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Writes [offset, byteLength, value] fields into a little-endian record.
function record(size, fields) {
  const buffer = Buffer.alloc(size);
  for (const [at, bytes, value] of fields) {
    if (bytes === 4) buffer.writeUInt32LE(value, at);
    else buffer.writeUInt16LE(value, at);
  }
  return buffer;
}

const UTF8_NAMES = 0x0800;
const DEFLATE = 8;
// A fixed time (1980-01-01 00:00) so the same files always give the same archive.
const DOS_TIME = 0;
const DOS_DATE = 0x21;

export function zip(entries) {
  const files = [];
  const directory = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const fileName = Buffer.from(name, 'utf8');
    const body = deflateRawSync(data);
    const crc = crc32(data);
    const local = record(30, [
      [0, 4, 0x04034b50], [4, 2, 20], [6, 2, UTF8_NAMES], [8, 2, DEFLATE], [10, 2, DOS_TIME], [12, 2, DOS_DATE],
      [14, 4, crc], [18, 4, body.length], [22, 4, data.length], [26, 2, fileName.length], [28, 2, 0],
    ]);
    const central = record(46, [
      [0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [8, 2, UTF8_NAMES], [10, 2, DEFLATE], [12, 2, DOS_TIME],
      [14, 2, DOS_DATE], [16, 4, crc], [20, 4, body.length], [24, 4, data.length], [28, 2, fileName.length],
      [30, 2, 0], [32, 2, 0], [34, 2, 0], [36, 2, 0], [38, 4, 0], [42, 4, offset],
    ]);
    files.push(local, fileName, body);
    directory.push(central, fileName);
    offset += local.length + fileName.length + body.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = record(22, [
    [0, 4, 0x06054b50], [4, 2, 0], [6, 2, 0], [8, 2, entries.length], [10, 2, entries.length],
    [12, 4, directorySize], [16, 4, offset], [20, 2, 0],
  ]);
  return Buffer.concat([...files, ...directory, end]);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const out = new URL('dist/' + skillName + '.zip', root);
  mkdirSync(new URL('dist/', root), { recursive: true });
  writeFileSync(out, zip(skillEntries()));
  console.log('스킬 파일을 만들었습니다: ' + fileURLToPath(out));
}
