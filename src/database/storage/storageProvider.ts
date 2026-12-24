import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getEnvConfig, type StorageProviderName } from '../../config/env.ts';
import { ValidationError } from '../validators/databaseValidators.ts';

export interface StoredObjectMeta {
  provider: StorageProviderName;
  objectKey: string;
  publicUrl: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
}

export interface StorageProvider {
  readonly name: StorageProviderName;
  saveBase64Image(params: {
    barbershopId: number;
    folder: 'logos' | 'covers' | 'products' | 'professionals' | 'clients' | 'cut_photos';
    entityId: string | number;
    dataUriOrBase64: string;
    mimeType?: string;
    consentGranted?: boolean;
    isPrivate?: boolean;
  }): Promise<StoredObjectMeta>;
  readObject(objectKey: string): Promise<Buffer | null>;
  deleteObject(objectKey: string): Promise<boolean>;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

export function parseBase64Payload(
  input: string,
  fallbackMime = 'image/png',
): { buffer: Buffer; mimeType: string; ext: string } {
  const trimmed = input.trim();
  const match = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  let mimeType = fallbackMime.toLowerCase();
  let rawBase64 = trimmed;
  if (match) {
    mimeType = match[1].toLowerCase();
    rawBase64 = match[2];
  }
  const ext = MIME_TO_EXT[mimeType] || 'bin';
  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length === 0) {
    throw new ValidationError('Arquivo de imagem vazio ou Base64 inválido.');
  }
  if (buffer.length > 5 * 1024 * 1024) {
    throw new ValidationError('Imagem excede o limite de 5 MB permitido pelo StorageProvider.');
  }
  return { buffer, mimeType, ext };
}

export class LocalPersistentStorageProvider implements StorageProvider {
  readonly name = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(process.cwd(), baseDir || getEnvConfig().storage.localDir);
  }

  private resolveSafePath(objectKey: string): string {
    const clean = objectKey.replace(/^\/+/, '').replace(/\.\./g, '');
    const target = path.resolve(this.baseDir, clean);
    if (!target.startsWith(this.baseDir)) {
      throw new ValidationError('Caminho de arquivo inválido.');
    }
    return target;
  }

  async saveBase64Image(params: {
    barbershopId: number;
    folder: 'logos' | 'covers' | 'products' | 'professionals' | 'clients' | 'cut_photos';
    entityId: string | number;
    dataUriOrBase64: string;
    mimeType?: string;
    consentGranted?: boolean;
    isPrivate?: boolean;
  }): Promise<StoredObjectMeta> {
    if (params.folder === 'cut_photos' && params.consentGranted === false) {
      throw new ValidationError(
        'Upload de foto de corte exige consentimento explícito registrado (LGPD).',
      );
    }
    const parsed = parseBase64Payload(params.dataUriOrBase64, params.mimeType);
    const sha256 = crypto.createHash('sha256').update(parsed.buffer).digest('hex');
    const objectKey = path.posix.join(
      `shop_${params.barbershopId}`,
      params.folder,
      `${params.entityId}_${sha256.slice(0, 12)}.${parsed.ext}`,
    );
    const absPath = this.resolveSafePath(objectKey);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, parsed.buffer);

    const visibilityPrefix = params.isPrivate ? '/api/storage/private' : '/api/storage/public';
    return {
      provider: this.name,
      objectKey,
      publicUrl: `${visibilityPrefix}/${objectKey}`,
      mimeType: parsed.mimeType,
      byteLength: parsed.buffer.length,
      sha256,
    };
  }

  async readObject(objectKey: string): Promise<Buffer | null> {
    try {
      const absPath = this.resolveSafePath(objectKey);
      return await fs.readFile(absPath);
    } catch {
      return null;
    }
  }

  async deleteObject(objectKey: string): Promise<boolean> {
    try {
      const absPath = this.resolveSafePath(objectKey);
      await fs.unlink(absPath);
      return true;
    } catch {
      return false;
    }
  }
}

export class ExternalUrlStorageProvider implements StorageProvider {
  readonly name = 'external' as const;

  async saveBase64Image(): Promise<StoredObjectMeta> {
    throw new ValidationError(
      'STORAGE_PROVIDER=external exige URL HTTP(S) externa; uploads binários diretos estão desabilitados neste modo.',
    );
  }

  async readObject(): Promise<Buffer | null> {
    return null;
  }

  async deleteObject(): Promise<boolean> {
    return false;
  }
}

export class FirebaseStorageProviderGuard implements StorageProvider {
  readonly name = 'firebase' as const;

  async saveBase64Image(): Promise<StoredObjectMeta> {
    throw new ValidationError(
      'Firebase Storage requer bucket configurado no plano/projeto correspondente; use STORAGE_PROVIDER=local para operar no Spark gratuito sem custos.',
    );
  }

  async readObject(): Promise<Buffer | null> {
    return null;
  }

  async deleteObject(): Promise<boolean> {
    return false;
  }
}

export function resolveStorageProvider(overrideDir?: string): StorageProvider {
  const cfg = getEnvConfig();
  if (overrideDir || cfg.storage.provider === 'local') {
    return new LocalPersistentStorageProvider(overrideDir);
  }
  if (cfg.storage.provider === 'external') {
    return new ExternalUrlStorageProvider();
  }
  return new FirebaseStorageProviderGuard();
}

export async function sanitizeOrOffloadImageUrl(params: {
  barbershopId: number;
  folder: 'logos' | 'covers' | 'products' | 'professionals' | 'clients' | 'cut_photos';
  entityId: string | number;
  urlOrDataUri: string | null | undefined;
  storage?: StorageProvider;
  consentGranted?: boolean;
  isPrivate?: boolean;
}): Promise<string | null> {
  if (!params.urlOrDataUri) return null;
  const trimmed = params.urlOrDataUri.trim();
  if (!trimmed) return null;
  if (!trimmed.toLowerCase().startsWith('data:image/')) {
    return trimmed;
  }
  const storage = params.storage ?? resolveStorageProvider();
  const saved = await storage.saveBase64Image({
    barbershopId: params.barbershopId,
    folder: params.folder,
    entityId: params.entityId,
    dataUriOrBase64: trimmed,
    consentGranted: params.consentGranted,
    isPrivate: params.isPrivate,
  });
  return saved.publicUrl;
}
