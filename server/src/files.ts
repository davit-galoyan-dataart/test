import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

export function storagePath(storageName: string): string {
  return path.join(config.uploadDir, path.basename(storageName));
}

export async function removeStoredFiles(storageNames: string[]): Promise<void> {
  await Promise.all(storageNames.map((n) => fs.unlink(storagePath(n)).catch(() => {})));
}

// Images are only rendered inline when they are of a safe raster type; anything else (svg, html...) is
// always served as a download so uploaded content can never execute in the app origin.
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']);
export const isInlineImage = (mime: string) => INLINE_IMAGE_TYPES.has(mime.toLowerCase());
