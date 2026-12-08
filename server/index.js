import { pathToFileURL } from 'node:url';
import { GoogleAuth } from 'google-auth-library';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createQuizServer } from './quiz.js';
import { QuizSheet } from './sheets.js';

export function createApp({ sheet, resource, issuer, verifier }) {
  const app = createMcpExpressApp({ allowedHosts: [resource.hostname] });
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  app.get(new URL(metadataUrl).pathname, (_req, res) => res.json({
    resource: resource.href, authorization_servers: [issuer], scopes_supported: ['quiz'],
  }));
  app.use('/mcp', requireBearerAuth({ verifier, requiredScopes: ['quiz'], resourceMetadataUrl: metadataUrl }));
  app.post('/mcp', async (req, res) => {
    const server = createQuizServer(sheet);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => res.set('Allow', 'POST').sendStatus(405));
  return app;
}

function required(name) {
  if (!process.env[name]?.trim()) throw new Error(name + ' 환경 변수가 필요합니다.');
  return process.env[name];
}

export function personalVerifier({ keys, issuer, subject, resource }) {
  return {
    async verifyAccessToken(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer, audience: resource.href, requiredClaims: ['exp', 'sub'], algorithms: ['RS256', 'ES256'],
        }));
      } catch {
        throw new InvalidTokenError('Invalid access token');
      }
      if (payload.sub !== subject) throw new InvalidTokenError('Unknown account');
      const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
      return { token, clientId: payload.client_id ?? payload.azp ?? '', scopes, expiresAt: payload.exp, resource };
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const resource = new URL('/mcp', required('PUBLIC_ORIGIN'));
  const issuer = required('OAUTH_ISSUER');
  const keyUrl = new URL(required('OAUTH_JWKS_URL'));
  if ([resource, new URL(issuer), keyUrl].some(url => url.protocol !== 'https:')) {
    throw new Error('공개 서버와 OAuth 주소에 HTTPS를 설정하세요.');
  }
  const verifier = personalVerifier({
    keys: createRemoteJWKSet(keyUrl), issuer, subject: required('OAUTH_SUBJECT'), resource,
  });
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheet = new QuizSheet(required('SPREADSHEET_ID'), auth);
  const port = Number(process.env.PORT ?? 3000);
  createApp({ sheet, resource, issuer, verifier }).listen(port, () => console.log('quiz-mcp listening on port', port));
}
