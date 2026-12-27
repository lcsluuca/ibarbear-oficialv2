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
  isPrivate: boolean;
}

export interface StorageStatsReport {
  provider: StorageProviderName;
  totalFiles: number;
  totalBytes: number;
  publicFiles: number;
  privateFiles: number;
  byShopCount: number;
  baseDir: string;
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
  getStats?(): Promise<StorageStatsReport>;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

const EXT_TO_ALLOWED_MIMES: Record<string, string[]> = {
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  webp: ['image/webp'],
  svg: ['image/svg+xml'],
};

export function detectImageSignature(buffer: Buffer): { mimeType: string; ext: string } | null {
  if (buffer.length < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  // Sanitized SVG
  const headText = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8').trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(headText)) {
    const fullText = buffer.toString('utf8');
    if (
      /<script\b/i.test(fullText) ||
      /on[a-z]+\s*=/i.test(fullText) ||
      /javascript:/i.test(fullText) ||
      /<foreignObject\b/i.test(fullText)
    ) {
      throw new ValidationError('SVG rejeitado por conter scripts ou atributos ativos não permitidos.');
    }
    return { mimeType: 'image/svg+xml', ext: 'svg' };
  }
  return null;
}

export function parseBase64Payload(
  input: string,
  fallbackMime = 'image/png',
): { buffer: Buffer; mimeType: string; ext: string } {
  const trimmed = input.trim();
  const match = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  let declaredMime = fallbackMime.toLowerCase();
  let rawBase64 = trimmed;
  if (match) {
    declaredMime = match[1].toLowerCase();
    rawBase64 = match[2];
  }
  if (!MIME_TO_EXT[declaredMime]) {
    throw new ValidationError(`MIME de imagem não suportado: ${declaredMime}.`);
  }
  const cleanB64 = rawBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    throw new ValidationError('Conteúdo Base64 inválido.');
  }
  const buffer = Buffer.from(cleanB64, 'base64');
  if (buffer.length === 0) {
    throw new ValidationError('Arquivo de imagem vazio ou Base64 inválido.');
  }
  const maxBytes = getEnvConfig().storage.maxUploadBytes;
  if (buffer.length > maxBytes) {
    throw new ValidationError(
      `Imagem excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(1)} MB permitido pelo StorageProvider.`,
    );
  }
  const detected = detectImageSignature(buffer);
  if (!detected) {
    throw new ValidationError('Assinatura binária inválida: apenas PNG, JPEG, WEBP e SVG seguro são aceitos.');
  }
  const expectedNormalized = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  if (detected.mimeType !== expectedNormalized) {
    throw new ValidationError(
      `Divergência entre MIME declarado (${declaredMime}) e assinatura binária (${detected.mimeType}).`,
    );
  }
  return { buffer, mimeType: detected.mimeType, ext: detected.ext };
}

export function assertSafeStorageSegment(objectKey: string): string[] {
  if (!objectKey || objectKey.includes('\0') || objectKey.includes('\\')) {
    throw new ValidationError('Caminho de arquivo inválido.');
  }
  const normalized = objectKey.replace(/^\/+/, '');
  const parts = normalized.split('/');
  if (parts.length !== 3) {
    throw new ValidationError('Estrutura de objectKey inválida.');
  }
  const [shopSeg, folder, file] = parts;
  if (!/^shop_\d+$/.test(shopSeg) || !/^[a-zA-Z0-9._-]+$/.test(file) || file.includes('..')) {
    throw new ValidationError('Segmento de arquivo inseguro ou inválido.');
  }
  const allowedFolders = new Set(['logos', 'covers', 'products', 'professionals', 'clients', 'cut_photos']);
  if (!allowedFolders.has(folder)) {
    throw new ValidationError('Pasta de armazenamento não permitida.');
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!EXT_TO_ALLOWED_MIMES[ext]) {
    throw new ValidationError('Extensão de arquivo não permitida.');
  }
  return parts;
}

export class LocalPersistentStorageProvider implements StorageProvider {
  readonly name = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(process.cwd(), baseDir || getEnvConfig().storage.localDir);
  }

  private resolveSafePath(objectKey: string): string {
    assertSafeStorageSegment(objectKey);
    const clean = objectKey.replace(/^\/+/, '');
    const target = path.resolve(this.baseDir, clean);
    const rel = path.relative(this.baseDir, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ValidationError('Tentativa de path traversal bloqueada.');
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
    if (!Number.isInteger(params.barbershopId) || params.barbershopId <= 0) {
      throw new ValidationError('barbershopId inválido para upload.');
    }
    if (params.folder === 'cut_photos' && params.consentGranted !== true) {
      throw new ValidationError(
        'Upload de foto de corte exige consentimento explícito registrado (LGPD).',
      );
    }
    const parsed = parseBase64Payload(params.dataUriOrBase64, params.mimeType);
    const sha256 = crypto.createHash('sha256').update(parsed.buffer).digest('hex');
    const safeEntity = String(params.entityId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'item';
    const isPrivate =
      params.isPrivate ?? (params.folder === 'clients' || params.folder === 'cut_photos');
    const objectKey = path.posix.join(
      `shop_${params.barbershopId}`,
      params.folder,
      `${safeEntity}_${sha256.slice(0, 12)}.${parsed.ext}`,
    );
    const absPath = this.resolveSafePath(objectKey);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, parsed.buffer);

    const visibilityPrefix = isPrivate ? '/api/storage/private' : '/api/storage/public';
    return {
      provider: this.name,
      objectKey,
      publicUrl: `${visibilityPrefix}/${objectKey}`,
      mimeType: parsed.mimeType,
      byteLength: parsed.buffer.length,
      sha256,
      isPrivate,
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

  async getStats(): Promise<StorageStatsReport> {
    let totalFiles = 0;
    let totalBytes = 0;
    let publicFiles = 0;
    let privateFiles = 0;
    const shops = new Set<string>();

    const walk = async (dir: string, depth = 0): Promise<void> => {
      if (depth > 4) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth === 0 && /^shop_\d+$/.test(entry.name)) {
            shops.add(entry.name);
          }
          await walk(full, depth + 1);
        } else if (entry.isFile()) {
          try {
            const st = await fs.stat(full);
            totalFiles += 1;
            totalBytes += st.size;
            const rel = path.relative(this.baseDir, full).replace(/\\/g, '/');
            if (/\/(clients|cut_photos)\//.test(`/${rel}`)) privateFiles += 1;
            else publicFiles += 1;
          } catch {
            // ignore transient file
          }
        }
      }
    };

    await walk(this.baseDir);
    return {
      provider: this.name,
      totalFiles,
      totalBytes,
      publicFiles,
      privateFiles,
      byShopCount: shops.size,
      baseDir: this.baseDir,
    };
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
