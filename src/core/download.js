import { ScupaError } from './errors.js';
import {
  attachmentId,
  PDF_SIZE_LIMIT,
  validatePortalResponse,
  validatePdf,
  describeDownload,
  isMaintenanceHtml,
  maintenanceError,
} from './safety.js';
/**
 * Validate both transports before any response can enter the PDF archive.
 * @param {{onInvalid?: (details: object) => void, onFallback?: () => void}} [options]
 */
export async function downloadPdf(page, context, href, options = {}) {
  const { onInvalid = () => {}, onFallback = () => {} } = options;
  attachmentId(href);
  const limit = PDF_SIZE_LIMIT;
  const tooLarge = () =>
    Object.assign(new ScupaError('INVALID_DOWNLOAD', 'Document exceeds the 64 MB safety limit.'), {
      retryable: false,
    });
  const inspect = (body, metadata, transport) => {
    if (body.length > limit) throw tooLarge();
    const details = describeDownload(body, metadata.status, metadata.contentType);
    try {
      validatePdf(body);
      return null;
    } catch {
      if (isMaintenanceHtml(body.subarray(0, 65536).toString())) throw maintenanceError();
      onInvalid({ transport, ...details });
    }
    // Some login responses carry an incorrect or missing Content-Type.
    validatePortalResponse(
      {
        ...metadata,
        loginPage: /<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(
          body.subarray(0, 65536).toString(),
        ),
      },
      'document download',
    );
    return details;
  };
  const response = await context.request.get(href, { timeout: 30000, maxRedirects: 0 });
  try {
    const headers = response.headers();
    const metadata = {
      status: response.status(),
      url: headers.location || response.url(),
      retryAfter: headers['retry-after'],
      contentType: headers['content-type'] || '',
    };
    validatePortalResponse(metadata, 'document download');
    if (Number(headers['content-length']) > limit) throw tooLarge();
    const body = await response.body();
    if (!inspect(body, metadata, 'request-context')) return body;
  } finally {
    await response.dispose();
  }
  onFallback();
  const result = await page.evaluate(
    async ({ href, limit }) => {
      const response = await fetch(href, {
        credentials: 'same-origin',
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(30000),
      });
      const metadata = {
        status: response.status,
        url: response.url || href,
        retryAfter: response.headers.get('retry-after'),
        contentType: response.headers.get('content-type') || '',
        loginPage: response.type === 'opaqueredirect',
      };
      if (!response.ok) return { ...metadata, tooLarge: false, base64: '' };
      if (Number(response.headers.get('content-length')) > limit)
        return { ...metadata, tooLarge: true, base64: '' };
      const reader = response.body?.getReader();
      const chunks = [];
      let length = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > limit) {
            await reader.cancel();
            return { ...metadata, tooLarge: true, base64: '' };
          }
          chunks.push(value);
        }
      }
      let binary = '';
      for (const chunk of chunks)
        for (let i = 0; i < chunk.length; i += 32768)
          binary += String.fromCharCode(...chunk.subarray(i, i + 32768));
      return {
        ...metadata,
        tooLarge: false,
        base64: window.btoa(binary),
      };
    },
    { href, limit },
  );
  validatePortalResponse(result, 'browser document download');
  if (result.tooLarge) throw tooLarge();
  const body = Buffer.from(result.base64, 'base64');
  const invalid = inspect(body, result, 'browser-fetch');
  if (invalid)
    throw Object.assign(
      new ScupaError(
        'INVALID_PDF_DOWNLOAD',
        `Bupa returned an invalid PDF through both download methods (HTTP ${invalid.status}; ${invalid.contentType}; ${invalid.format}; ${invalid.bytes} bytes). Downloaded PDFs have been kept. Diagnostic details were saved in the archive reports folder.`,
      ),
      { retryable: true, retryAfterMs: 5000 },
    );
  return body;
}
