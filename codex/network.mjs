export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 280 * 1024 * 1024;
export const MAX_PIXELS = 32 * 1024 * 1024;

// Enforce the bound while streaming, including chunked responses without a length.
export async function readLimited(response, max) {
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw Error('响应超过大小限制');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw Error('响应超过大小限制');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally { reader.releaseLock(); }
}

export async function resultBytes(row, signal) {
  if (row.b64) {
    const raw = row.b64.replace(/^data:image\/[-\w+.]+;base64,/, '');
    if (raw.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw Error('图片超过 50 MiB');
    const bytes = Buffer.from(raw, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) throw Error('图片超过 50 MiB');
    return bytes;
  }
  const url = new URL(row.url);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('图片下载需要 HTTPS 地址');
  const response = await fetch(url, {signal, redirect:'error', credentials:'omit'});
  if (!response.ok) { await response.body?.cancel(); throw Error('下载图片失败，HTTP ' + response.status); }
  return readLimited(response, MAX_IMAGE_BYTES);
}
