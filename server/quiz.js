import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const uri = 'ui://widget/quiz-v1.html';
const mimeType = 'text/html+skybridge';
const fragment = readFileSync(new URL('../widget/quiz-widget.html', import.meta.url), 'utf8');
const html = '<!doctype html><html lang="ko" data-quiz-app><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + fragment + '</body></html>';
const securitySchemes = [{ type: 'oauth2', scopes: ['quiz'] }];
const content = text => [{ type: 'text', text }];

export function createQuizServer(sheet) {
  const server = new McpServer({ name: 'quiz-mcp', version: '1.0.0' });
  server.registerResource('quiz-widget', uri, { mimeType }, async () => ({
    contents: [{ uri, mimeType, text: html }],
  }));

  server.registerTool('get_quiz', {
    title: '퀴즈 열기',
    description: '시트의 문제를 읽어 퀴즈 화면을 엽니다. 오답만 풀 때는 wrongOnly를 true로 지정하세요.',
    inputSchema: { wrongOnly: z.boolean().default(false) },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { securitySchemes, ui: { resourceUri: uri }, 'openai/outputTemplate': uri },
  }, async ({ wrongOnly }) => {
    const questions = await sheet.getQuestions(wrongOnly);
    return { structuredContent: { questions }, content: content(questions.length + '개의 문제를 불러왔습니다.') };
  });

  server.registerTool('append_wrong_answers', {
    title: '오답노트에 기록',
    description: '기록 요청을 받으면 서술형을 먼저 채점하고 객관식·단답 오답과 부족한 서술형을 한 번에 보냅니다. 위젯이 보낸 requestId와 각 답안을 재시도 시에도 그대로 사용하세요. 모두 정답이면 호출할 필요가 없습니다.',
    inputSchema: {
      requestId: z.string().uuid(),
      entries: z.array(z.object({
        questionId: z.string().trim().min(1), answer: z.string().min(1),
        feedback: z.string().optional().describe('서술형은 채점 결과와 부족한 점을 입력하세요.'),
      })).min(1),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { securitySchemes },
  }, async ({ requestId, entries }) => {
    await sheet.appendWrongAnswers(requestId, entries);
    return { content: content('오답노트에 ' + entries.length + '건이 기록되어 있습니다.') };
  });

  server.registerTool('get_sheet_info', {
    title: '연결된 시트 확인',
    description: '퀴즈가 문제를 읽고 오답을 기록하는 구글 시트의 제목과 주소를 알려 줍니다. 어느 시트에 연결되어 있는지 물으면 사용하세요.',
    inputSchema: {},
    outputSchema: { title: z.string().nullable(), url: z.string().url() },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { securitySchemes },
  }, async () => {
    const info = await sheet.getInfo();
    const text = info.title
      ? '연결된 시트: ' + info.title + '\n' + info.url
      : '연결된 시트 주소: ' + info.url + '\n시트 제목을 읽지 못했습니다. 서비스 계정이 이 시트에 편집자로 공유되어 있는지 확인하세요.';
    return { structuredContent: info, content: content(text) };
  });
  return server;
}
