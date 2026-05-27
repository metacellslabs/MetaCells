import { getArtifactBinary, getArtifactById } from './index.js';
import { authenticateAppRequest } from '../auth/server.js';
import { getAppAuthConfig } from '../auth/index.js';
import { verifyHs256Token } from '../auth/token.js';

function contentDisposition(fileName) {
  const raw = String(fileName || 'artifact')
    .replace(/[\r\n"]/g, '_')
    .trim() || 'artifact';
  const asciiFallback =
    raw.replace(/[^\x20-\x7E]/g, '_').replace(/\\/g, '_').trim() || 'artifact';
  const encoded = encodeURIComponent(raw)
    .replace(/['()]/g, (match) => `%${match.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/\*/g, '%2A');
  if (asciiFallback === raw) {
    return `inline; filename="${asciiFallback}"`;
  }
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function createArtifactMiddleware() {
  return async (req, res, next) => {
    const url = String(req.url || '');
    const match = url.match(/^\/artifacts\/([^/?#]+)/);
    if (!match) {
      next();
      return;
    }

    try {
      const artifactId = decodeURIComponent(match[1]);
      try {
        await authenticateAppRequest(req, { allowQueryToken: true });
      } catch (_error) {
        const publicToken = String(
          (req.query && (req.query.public_token || req.query.publicToken)) || '',
        ).trim();
        let publicAccess = false;
        if (publicToken) {
          try {
            const config = getAppAuthConfig();
            const payload = verifyHs256Token(publicToken, config.secret);
            publicAccess =
              String(payload && payload.typ || '') === 'metacells-artifact-public' &&
              String(payload && payload.artifactId || '') === artifactId;
          } catch (__error) {
            publicAccess = false;
          }
        }
        if (!publicAccess) {
          res.statusCode = 401;
          res.setHeader('WWW-Authenticate', 'Bearer');
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Unauthorized');
          return;
        }
      }

      const artifact = await getArtifactById(artifactId);
      if (!artifact) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Artifact not found');
        return;
      }

      if (artifact.kind === 'text') {
        const body = Buffer.from(String(artifact.text || ''), 'utf8');
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          String(artifact.mimeType || 'text/plain; charset=utf-8'),
        );
        res.setHeader('Content-Length', String(body.length));
        res.setHeader(
          'Content-Disposition',
          contentDisposition(artifact.fileName),
        );
        res.end(body);
        return;
      }

      const binary = await getArtifactBinary(artifactId);
      if (!binary || !binary.buffer || !binary.buffer.length) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Artifact not found');
        return;
      }

      res.statusCode = 200;
      res.setHeader(
        'Content-Type',
        String(binary.mimeType || 'application/octet-stream'),
      );
      res.setHeader('Content-Length', String(binary.buffer.length));
      res.setHeader('Content-Disposition', contentDisposition(binary.fileName));
      res.end(binary.buffer);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Failed to serve artifact');
    }
  };
}
