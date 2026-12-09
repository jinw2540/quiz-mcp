import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { skillEntries, skillName, zip } from '../scripts/pack-skill.mjs';

const widgetBytes = readFileSync(new URL('../widget/quiz-widget.html', import.meta.url));
const skillBytes = readFileSync(new URL('../skill/quiz-sheet/SKILL.md', import.meta.url));
const widget = widgetBytes.toString('utf8');
const skill = skillBytes.toString('utf8');
const START = '/*QUESTIONS*/';
const END = '/*END*/';

// What SKILL.md tells Claude to do: replace the sample with JSON, writing every < as <.
const embed = questions => widget.slice(0, widget.indexOf(START) + START.length)
  + JSON.stringify(questions).replace(/</g, '\\u003c') + widget.slice(widget.indexOf(END));
const scriptOf = html => html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.indexOf('</script>'));
const count = (text, part) => text.split(part).length - 1;

test('위젯에 문제를 넣을 자리가 한 군데만 표시되어 있다', () => {
  assert.equal(count(widget, START), 1);
  assert.equal(count(widget, END), 1);
  assert.ok(widget.indexOf(START) < widget.indexOf(END));
  assert.doesNotThrow(() => new Function(scriptOf(widget)));
});

test('스킬 방식으로 넣은 문제는 </script>가 있어도 화면 스크립트를 깨지 않는다', () => {
  const questions = [
    { id: 'Q1', t: 'mc', u: '단원', q: '</script><b>"따옴표"</b> \\ 역슬래시\n줄바꿈', o: ['가', '나', '다', '라', '마'], a: 4, e: '해설 <!--' },
    { id: 'Q2', t: 'short', u: '', q: '단답', a: ['A', '에이'], e: '' },
    { id: 'Q3', t: 'essay', u: '단원', q: '서술', a: '모범답안', e: '채점 기준' },
  ];
  const html = embed(questions);
  assert.equal(count(html, '</script>'), count(widget, '</script>'));
  assert.doesNotThrow(() => new Function(scriptOf(html)));
  assert.deepEqual(JSON.parse(html.slice(html.indexOf(START) + START.length, html.indexOf(END))), questions);
});

test('스킬 지침의 이름과 위젯 표시가 실제 파일과 맞다', () => {
  const front = skill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)?.[1];
  assert.ok(front, 'SKILL.md 머리말이 없습니다');
  assert.match(front, new RegExp('^name: ' + skillName + '\\r?$', 'm'));
  const description = front.match(/^description: (.+?)\r?$/m)?.[1] ?? '';
  assert.ok(description.length > 0 && description.length <= 1024);
  for (const text of ['quiz-widget.html', START, END]) assert.ok(skill.includes(text), text);
});

test('스킬 zip에 지침과 위젯이 그대로 들어가고 매번 같은 파일이 나온다', () => {
  const archive = zip(skillEntries());
  const end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end), 0x06054b50);
  const files = {};
  let at = archive.readUInt32LE(end + 16);
  for (let n = archive.readUInt16LE(end + 10); n > 0; n--) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50);
    const nameLength = archive.readUInt16LE(at + 28);
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    const local = archive.readUInt32LE(at + 42);
    assert.equal(archive.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = zlib.inflateRawSync(archive.subarray(start, start + archive.readUInt32LE(at + 20)));
    if (zlib.crc32) assert.equal(zlib.crc32(data), archive.readUInt32LE(at + 16));
    files[name] = data;
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  assert.deepEqual(files, { 'quiz-sheet/SKILL.md': skillBytes, 'quiz-sheet/quiz-widget.html': widgetBytes });
  assert.deepEqual(zip(skillEntries()), archive);
});
