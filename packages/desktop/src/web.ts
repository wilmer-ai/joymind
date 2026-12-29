import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { redactText } from '@joymind/core';

const blocked = new BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
  ['168.63.129.16', 32],
] as const)
  blocked.addSubnet(ip, prefix);
export function publicAddress(addresses: string[]) {
  if (!addresses.length || addresses.some((a) => !isIPv4(a) || blocked.check(a))) throw Error('Only public IPv4 sites are supported');
  return addresses[0]!;
}
export function publicURL(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname) ||
    /(?:^|\.)(localhost|internal|local|home|lan|test|invalid)$/.test(url.hostname) ||
    redactText(url.href) !== url.href
  )
    throw Error('Use a public HTTPS URL without credentials, query or fragments');
  return url;
}
export const htmlLimit = 512 * 1024;
export function decodePage(bytes: Buffer, type: string) {
  const media = type.split(';')[0]?.trim().toLowerCase();
  if (bytes.length > htmlLimit || !['text/html', 'text/plain'].includes(media ?? ''))
    throw Error('Unsupported type or page too large');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return media === 'text/plain' ? '<pre>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>' : text;
}
export async function downloadPage(raw: string) {
  const url = publicURL(raw);
  const signal = AbortSignal.timeout(10000);
  const results = await Promise.race([
    lookup(url.hostname, { family: 4, all: true }),
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(Error('DNS timeout')), { once: true });
    }),
  ]);
  const ip = publicAddress(results.map((a) => a.address));
  // Connect to the vetted address without resolving again. Use the original
  // hostname for TLS identity and Host. No cookie jar, proxies or redirects.
  return new Promise<string>((resolve, reject) => {
    const request = get(
      {
        hostname: ip,
        servername: url.hostname,
        port: 443,
        agent: false,
        path: url.pathname,
        signal,
        rejectUnauthorized: true,
        headers: { Host: url.hostname, Accept: 'text/html, text/plain', 'Accept-Encoding': 'identity' },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('error', reject);
        if (response.statusCode !== 200 || !/^identity$/i.test(response.headers['content-encoding'] ?? 'identity')) {
          response.destroy();
          reject(Error('Unexpected status, redirect or encoding'));
          return;
        }
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > htmlLimit) {
            response.destroy();
            reject(Error('Page too large'));
            return;
          }
          chunks.push(chunk);
        });
        response.once('end', () => {
          try {
            resolve(decodePage(Buffer.concat(chunks), response.headers['content-type'] ?? ''));
          } catch {
            reject(Error('Unsupported or malformed document'));
          }
        });
      },
    );
    request.once('error', reject);
  });
}
