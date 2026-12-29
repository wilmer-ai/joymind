import { it, expect } from 'vitest';
import { decodePage, htmlLimit, publicAddress, publicURL } from './web.js';
it('rejects local and mixed DNS answers before connecting', () => {
  for (const ip of [
    '0.0.0.0',
    '127.0.0.1',
    '10.1.1.1',
    '172.20.1.4',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '::ffff:127.0.0.1',
    '168.63.129.16',
    '224.1.2.3',
  ])
    expect(() => publicAddress(['1.1.1.1', ip])).toThrow();
  expect(publicAddress(['1.1.1.1'])).toBe('1.1.1.1');
});
it('accepts only explicit public HTTPS destinations', () => {
  for (const address of [
    'file:///home',
    'http://example.com',
    'https://x.local',
    'https://127.1',
    'https://user:pass@example.com',
    'https://example.com:8888',
    'https://example.com/?q=test',
    'https://[::1]',
  ])
    expect(() => publicURL(address)).toThrow();
  expect(publicURL('https://example.com/docs').pathname).toBe('/docs');
});
it('rejects unsupported encodings, content types and excessive bytes', () => {
  expect(() => decodePage(Buffer.alloc(htmlLimit + 1), 'text/html')).toThrow();
  expect(() => decodePage(Buffer.from([255]), 'text/html')).toThrow();
  expect(() => decodePage(Buffer.from('x'), 'application/octet-stream')).toThrow();
  expect(decodePage(Buffer.from('<x>&'), 'text/plain; charset=utf-8')).toBe('<pre>&lt;x>&amp;</pre>');
});
