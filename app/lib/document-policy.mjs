/**
 * The Content-Security-Policy every React Router page is served with.
 *
 * Scripts run only from this origin or inline with the per-response nonce that
 * React Router stamps on its own inline scripts, so injected markup cannot run
 * code. Card audio is played from Blob URLs, and the OCR preview shows an
 * uploaded image as a data: URL. Styles stay open to inline use: React writes
 * style attributes and sanitized card HTML may carry them. Only this origin
 * may frame a page; the nursery handbook embeds /lesson-card/... that way.
 * Development adds WebSocket connections for Vite's hot reload.
 */
export function documentPolicy(nonce, { development = false } = {}) {
  if (!/^[A-Za-z0-9+/]{16,}={0,2}$/u.test(String(nonce || ''))) {
    throw new Error('documentPolicy requires a base64 nonce');
  }
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    development ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}
