import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const receipt = z.object({
  jobId: z.string().uuid(),
  status: z.literal('Accepted'),
  sha256: z.string().regex(/^[a-f\d]{64}$/i),
});

export function verifyNotary(value: unknown, submission: string, digest: string): void {
  const parsed = receipt.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.jobId.toLowerCase() !== submission.toLowerCase() ||
    parsed.data.sha256.toLowerCase() !== digest.toLowerCase()
  ) {
    throw new Error('Apple notarization receipt does not match this submission and upload');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, submission, digest] = process.argv.slice(2);
  if (!file || !submission || !digest) throw new Error('Expected the receipt path, submission ID and upload digest');
  verifyNotary(JSON.parse(readFileSync(file, 'utf8')), submission, digest);
  console.log('Verified Apple notarization receipt and upload SHA-256');
}
