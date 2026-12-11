import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import sharp from 'sharp';
import { config } from '../../src/config.js';
import { copyToFreshKey, photoUrl, processPhoto } from '../../src/services/photos.js';

let uploadRoot = '';
let oldUploadDir = '';

beforeAll(async () => {
  oldUploadDir = config.uploadDir;
  uploadRoot = await mkdtemp(join(tmpdir(), 'ld-photo-unit-'));
  config.uploadDir = uploadRoot;
});

afterAll(async () => {
  config.uploadDir = oldUploadDir;
  await rm(uploadRoot, { recursive: true, force: true });
});

describe('photo pipeline characterization (RR-LD-002 AC2-3)', () => {
  it('re-encodes to bounded webp plus thumbnail at unguessable keys and strips metadata', async () => {
    const png = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: '#336699' },
    }).png().toBuffer();

    const p = await processPhoto(png);

    expect(p.storage_key).toMatch(/^reports\/[0-9a-f-]{36}\.webp$/);
    expect(p.thumb_key).toMatch(/^reports\/[0-9a-f-]{36}_t\.webp$/);
    expect(p.content_type).toBe('image/webp');
    expect(p.width).toBe(1600);
    expect(p.height).toBe(800);

    const fullMeta = await sharp(await readFile(join(uploadRoot, p.storage_key))).metadata();
    const thumbMeta = await sharp(await readFile(join(uploadRoot, p.thumb_key))).metadata();
    expect(fullMeta.format).toBe('webp');
    expect(fullMeta.exif).toBeUndefined();
    expect(thumbMeta.width).toBe(400);
  });

  it('uses absolute local upload URLs when S3 public storage is not configured', () => {
    expect(photoUrl('reports/x.webp')).toBe(`${config.apiPublicUrl}/uploads/reports/x.webp`);
  });

  it('copies moderation objects to fresh keys and leaves missing sources unchanged', async () => {
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000000' } }).png().toBuffer();
    const p = await processPhoto(png);
    const fresh = await copyToFreshKey(p.storage_key);
    expect(fresh).not.toBe(p.storage_key);
    expect(fresh).toMatch(/^reports\/[0-9a-f-]{36}\.webp$/);
    await expect(readFile(join(uploadRoot, fresh))).resolves.toBeInstanceOf(Buffer);
    await expect(copyToFreshKey('reports/missing.webp')).resolves.toBe('reports/missing.webp');
  });
});
