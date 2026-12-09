import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp, personalVerifier } from '../server/index.js';
import { parseQuestions, QuizSheet } from '../server/sheets.js';

const questions = [
  ['Q1', '단원', '선택', '가', '나', '다', '라', 3, '선택 해설', '객관식'],
  ['Q2', '단원', '단답', '', '', '', '', 'A | 에이', '단답 해설', '단답'],
  ['Q3', '단원', '서술', '', '', '', '', '모범답안', '채점 기준', '서술'],
];
const headers = ['ID', '단원', '문제', '보기1', '보기2', '보기3', '보기4', '정답', '해설', '유형'];
const fiveChoice = ['Q4', '단원', '다섯 보기', '가', '나', '다', '라', 5, '해설', '객관식', '마'];
const requestId = 'a3723913-dc2e-469d-a38e-ad9589a4f438';
const entries = [
  { questionId: 'Q1', answer: '1. 가' },
  { questionId: 'Q3', answer: '=내 답', feedback: '근거가 부족함' },
];

test('시트 세 유형과 빈 행을 읽고 잘못된 행 번호를 알려 준다', () => {
  const parsed = parseQuestions([...questions, []]);
  assert.deepEqual(parsed.map(q => q.a), [2, ['A', '에이'], '모범답안']);
  assert.deepEqual(parsed[0].o, ['가', '나', '다', '라']);
  assert.throws(() => parseQuestions([...questions, questions[0]]), /5행.*중복/);
  assert.throws(() => parseQuestions([['Q1']]), /2행/);
});

test('4지선다와 5지선다를 섞고 보기5가 없는 행의 정답 5를 거부한다', () => {
  const fiveHeaders = [...headers, '보기5'];
  const [four, five] = parseQuestions([questions[0], fiveChoice], fiveHeaders);
  assert.equal(four.o.length, 4);
  assert.deepEqual(five.o, ['가', '나', '다', '라', '마']);
  assert.equal(five.a, 4);
  assert.throws(() => parseQuestions([fiveChoice.slice(0, 10)], fiveHeaders), /2행.*1~4/);
  assert.throws(() => parseQuestions([fiveChoice.with(7, 6)], fiveHeaders), /2행.*1~5/);
  assert.throws(() => parseQuestions([fiveChoice.with(5, '')], fiveHeaders), /보기1~4/);
  const insertAfterFourth = row => [...row.slice(0, 7), row[10] ?? '', ...row.slice(7, 10)];
  assert.deepEqual(parseQuestions([questions[0], fiveChoice].map(insertAfterFourth), insertAfterFourth(fiveHeaders)), [four, five]);
  assert.deepEqual(parseQuestions([[...questions[0], '별도 메모']], [...headers, '메모']), [four]);
});

test('오답 필터, 원자적 저장, 응답 유실 및 중복 재시도', async () => {
  let namedRanges = [];
  let writes = 0;
  const sheet = new QuizSheet('test-sheet', { async request({ url, data }) {
    if (url.includes('values:batchGet')) {
      const ranges = new URL(url).searchParams.getAll('ranges');
      assert.equal(ranges[0], "'문제'!A1:K");
      const valueRanges = [{ values: [[...headers, '보기5'], ...questions, fiveChoice] }];
      if (ranges.length === 2) {
        assert.equal(ranges[1], "'오답노트'!B2:B");
        valueRanges.push({ values: [['Q1'], ['Q1'], ['Q4'], ['missing']] });
      }
      return { data: { valueRanges } };
    }
    if (url.endsWith(':batchUpdate')) {
      writes++;
      const [marker, append] = data.requests;
      assert.equal(append.appendCells.sheetId, 0);
      const rows = append.appendCells.rows.map(row => row.values.map(cell => cell.userEnteredValue.stringValue));
      assert.match(rows[0][0], /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
      assert.deepEqual(rows[0].slice(1), ['Q1', '선택', '1. 가', '3. 다', '선택 해설']);
      assert.deepEqual(rows[1].slice(1), ['Q3', '서술', '=내 답', '모범답안', '근거가 부족함']);
      assert.deepEqual(rows[2].slice(1), ['Q4', '다섯 보기', '2. 나', '5. 마', '해설']);
      namedRanges = [marker.addNamedRange.namedRange];
      throw new Error('response lost after commit');
    }
    return { data: { sheets: [{ properties: { title: '오답노트', sheetId: 0 } }], namedRanges } };
  } });
  assert.deepEqual((await sheet.getQuestions(true)).map(q => q.id), ['Q1', 'Q4']);
  await assert.rejects(sheet.appendWrongAnswers(requestId, [{ questionId: 'X', answer: 'x' }]), /없는 ID/);
  const answers = [...entries, { questionId: 'Q4', answer: '2. 나' }];
  await sheet.appendWrongAnswers(requestId, answers);
  await sheet.appendWrongAnswers(requestId, answers);
  assert.equal(writes, 1);
  await assert.rejects(sheet.appendWrongAnswers(requestId, [entries[0]]), /다른 답안/);
});

test('연결된 시트의 제목과 주소를 알려 주고, 읽지 못해도 주소는 돌려준다', async () => {
  const url = 'https://docs.google.com/spreadsheets/d/test-sheet/edit';
  const requested = [];
  const sheet = new QuizSheet('test-sheet', { async request(options) {
    requested.push(options.url);
    return { data: { properties: { title: '문제풀이 오답노트' } } };
  } });
  assert.deepEqual(await sheet.getInfo(), { title: '문제풀이 오답노트', url });
  assert.deepEqual(requested, ['https://sheets.googleapis.com/v4/spreadsheets/test-sheet?fields=properties.title']);
  const denied = new QuizSheet('test-sheet', { async request() { throw new Error('403'); } });
  assert.deepEqual(await denied.getInfo(), { title: null, url });
});

test('OAuth로 보호된 HTTP MCP에서 도구와 위젯을 사용한다', async t => {
  const resource = new URL('https://127.0.0.1/mcp');
  const issuer = 'https://issuer.example';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const verifier = personalVerifier({ resource, issuer, keys: publicKey, subject: 'owner' });
  const sign = (sub, scope, audience = resource.href) => new SignJWT({ scope })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer).setSubject(sub)
    .setAudience(audience).setExpirationTime('5m').sign(privateKey);
  const calls = [];
  const sheet = {
    async getQuestions(wrongOnly) { calls.push(wrongOnly); return parseQuestions(questions); },
    async appendWrongAnswers(id, rows) { calls.push({ id, rows }); },
    async getInfo() { calls.push('info'); return { title: '시트', url: 'https://docs.google.com/spreadsheets/d/x/edit' }; },
  };
  const listener = createApp({ sheet, issuer, resource, verifier }).listen(0, '127.0.0.1');
  t.after(() => listener.close());
  await once(listener, 'listening');
  const url = new URL('http://127.0.0.1:' + listener.address().port + '/mcp');
  const meta = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', url));
  assert.equal((await meta.json()).resource, resource.href);
  const unauth = await fetch(url, { method: 'POST' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate'), /resource_metadata=/);
  for (const [sub, scope, audience, status] of [
    ['other', 'quiz', resource.href, 401], ['owner', '', resource.href, 403],
    ['owner', 'quiz', 'https://other.example', 401],
  ]) {
    const invalid = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + await sign(sub, scope, audience) } });
    assert.equal(invalid.status, status);
  }
  const client = new Client({ name: 'quiz-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: 'Bearer ' + await sign('owner', 'quiz') } },
  }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['get_quiz', 'append_wrong_answers', 'get_sheet_info']);
  const { contents } = await client.readResource({ uri: tools[0]._meta['openai/outputTemplate'] });
  assert.match(contents[0].text, /<html lang="ko" data-quiz-app>/);
  const quiz = await client.callTool({ name: 'get_quiz', arguments: { wrongOnly: true } });
  assert.equal(quiz.structuredContent.questions.length, 3);
  const append = await client.callTool({ name: 'append_wrong_answers', arguments: { requestId, entries } });
  assert.match(append.content[0].text, /2건/);
  const info = await client.callTool({ name: 'get_sheet_info', arguments: {} });
  assert.deepEqual(info.structuredContent, { title: '시트', url: 'https://docs.google.com/spreadsheets/d/x/edit' });
  assert.match(info.content[0].text, /연결된 시트: 시트\nhttps:/);
  assert.deepEqual(calls, [true, { id: requestId, rows: entries }, 'info']);
});
