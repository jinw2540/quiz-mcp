import { createHash } from 'node:crypto';

const types = new Map([['객관식', 'mc'], ['단답', 'short'], ['서술', 'essay']]);
const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function parseQuestions(rows) {
  const questions = [];
  const seen = new Set();
  for (const [index, row] of rows.entries()) {
    const cells = row.map(value => String(value ?? '').trim());
    if (!cells.some(Boolean)) continue;
    const [id, u, q] = cells;
    const [a = '', e = '', type] = cells.slice(7);
    const t = types.get(type);
    const invalid = reason => new Error('문제 탭 ' + (index + 2) + '행: ' + reason);
    if (!id || !q || !a || !t) throw invalid('ID, 문제, 정답, 유형을 확인하세요.');
    if (seen.has(id)) throw invalid('중복된 ID ' + id);
    seen.add(id);
    const item = { id, u, q, t, e, a };
    if (t === 'mc') {
      item.o = cells.slice(3, 7);
      if (item.o.length !== 4 || item.o.some(option => !option) || !/^[1-4]$/.test(a)) {
        throw invalid('보기 네 개와 1~4 사이의 정답 번호가 필요합니다.');
      }
      item.a = Number(a) - 1;
    }
    if (t === 'short') {
      item.a = a.split('|').map(answer => answer.trim()).filter(Boolean);
      if (!item.a.length) throw invalid('인정할 단답이 필요합니다.');
    }
    questions.push(item);
  }
  return questions;
}

export class QuizSheet {
  constructor(spreadsheetId, auth) {
    this.base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
    this.auth = auth;
  }

  async request(path, options = {}) {
    return (await this.auth.request({ url: this.base + path, ...options })).data;
  }

  async getQuestions(wrongOnly = false) {
    const ranges = new URLSearchParams({ ranges: "'문제'!A2:J" });
    if (wrongOnly) ranges.append('ranges', "'오답노트'!B2:B");
    const { valueRanges } = await this.request('/values:batchGet?' + ranges);
    const questions = parseQuestions(valueRanges[0].values ?? []);
    if (!wrongOnly) return questions;
    const ids = new Set((valueRanges[1].values ?? []).map(row => String(row[0] ?? '').trim()));
    return questions.filter(question => ids.has(question.id));
  }

  async appendWrongAnswers(requestId, entries) {
    const markerId = 'quiz_' + requestId.replaceAll('-', '').toLowerCase();
    const digest = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
    const name = markerId + '_' + digest;
    const metadata = await this.request('?fields=sheets(properties(sheetId,title)),namedRanges(namedRangeId,name)');
    const existing = metadata.namedRanges?.find(range => range.namedRangeId === markerId);
    if (existing) {
      if (existing.name !== name) throw new Error('같은 요청 ID에 다른 답안이 이미 기록되어 있습니다.');
      return;
    }
    const sheetId = metadata.sheets.find(sheet => sheet.properties.title === '오답노트')?.properties.sheetId;
    if (sheetId === undefined) throw new Error('오답노트 탭을 찾을 수 없습니다.');
    const questions = new Map((await this.getQuestions()).map(question => [question.id, question]));
    const when = timestamp.format(new Date());
    const rows = entries.map(({ questionId, answer, feedback }) => {
      const q = questions.get(questionId);
      if (!q) throw new Error('문제 탭에 없는 ID: ' + questionId);
      if (q.t === 'essay' && !feedback?.trim()) throw new Error(questionId + '의 서술형 채점 결과가 필요합니다.');
      const correct = q.t === 'mc' ? (q.a + 1) + '. ' + q.o[q.a] : q.t === 'short' ? q.a.join(' | ') : q.a;
      return { values: [when, q.id, q.q, answer, correct, feedback || q.e].map(stringValue => ({ userEnteredValue: { stringValue } })) };
    });

    // The unique marker and all rows commit atomically, even across server instances.
    const requests = [
      { addNamedRange: { namedRange: { namedRangeId: markerId, name,
        range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 } } } },
      { appendCells: { sheetId, rows, fields: 'userEnteredValue' } },
    ];
    try {
      await this.request(':batchUpdate', { method: 'POST', data: { requests } });
    } catch (error) {
      // A concurrent retry may have committed, or the original response may have been lost.
      const latest = await this.request('?fields=namedRanges(namedRangeId,name)');
      if (!latest.namedRanges?.some(range => range.namedRangeId === markerId && range.name === name)) throw error;
    }
  }
}
