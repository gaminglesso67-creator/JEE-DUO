import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { createSupabaseServiceClient } from "@/lib/supabase/server";
import {
  getDataDir,
  getSessionSecretBytes,
  isSupabaseCloudConfigured,
} from "@/lib/env";

export type PrivateBucketName =
  | "exam-papers"
  | "answer-keys"
  | "solutions"
  | "question-assets"
  | "avatars";

const ALLOWED_BUCKETS: Set<PrivateBucketName> = new Set([
  "exam-papers",
  "answer-keys",
  "solutions",
  "question-assets",
  "avatars",
]);

const MAX_FILE_SIZE_BYTES = 35 * 1024 * 1024; // 35 MB cap for large scanned JEE papers

const ALLOWED_MIME_TYPES: Record<PrivateBucketName, Set<string>> = {
  "exam-papers": new Set(["application/pdf"]),
  "answer-keys": new Set([
    "application/pdf",
    "text/csv",
    "application/json",
    "text/plain",
  ]),
  solutions: new Set([
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
  ]),
  "question-assets": new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/svg+xml",
  ]),
  avatars: new Set(["image/png", "image/jpeg", "image/webp"]),
};

function sanitizeStorageKey(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.includes("..") || normalized.length === 0) {
    throw new Error("Invalid storage path.");
  }
  return normalized;
}

export function validateUploadMetadata(params: {
  bucket: PrivateBucketName;
  mimeType: string;
  sizeBytes: number;
}): void {
  if (!ALLOWED_BUCKETS.has(params.bucket)) {
    throw new Error(`Unsupported private bucket: ${params.bucket}`);
  }
  if (params.sizeBytes <= 0 || params.sizeBytes > MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `File size must be between 1 byte and ${Math.round(
        MAX_FILE_SIZE_BYTES / (1024 * 1024)
      )} MB.`
    );
  }
  const allowedMimes = ALLOWED_MIME_TYPES[params.bucket];
  if (!allowedMimes.has(params.mimeType)) {
    throw new Error(
      `Disallowed MIME type "${params.mimeType}" for bucket "${params.bucket}".`
    );
  }
}

export async function uploadPrivateObject(params: {
  bucket: PrivateBucketName;
  objectPath: string;
  data: Buffer | Uint8Array;
  mimeType: string;
}): Promise<{ bucket: PrivateBucketName; storagePath: string }> {
  const safePath = sanitizeStorageKey(params.objectPath);
  validateUploadMetadata({
    bucket: params.bucket,
    mimeType: params.mimeType,
    sizeBytes: params.data.byteLength,
  });

  if (isSupabaseCloudConfigured()) {
    const sb = createSupabaseServiceClient();
    if (!sb) {
      throw new Error(
        "SUPABASE_SERVICE_ROLE_KEY is required on the server for private storage uploads."
      );
    }
    let { error } = await sb.storage
      .from(params.bucket)
      .upload(safePath, params.data, {
        contentType: params.mimeType,
        upsert: true,
      });

    // Auto-provision private bucket on first upload if it does not exist yet
    if (error && /not found|does not exist/i.test(error.message)) {
      await sb.storage.createBucket(params.bucket, { public: false }).catch(() => {});
      const retry = await sb.storage
        .from(params.bucket)
        .upload(safePath, params.data, {
          contentType: params.mimeType,
          upsert: true,
        });
      error = retry.error;
    }

    if (error) {
      throw new Error(`Supabase Storage upload failed: ${error.message}`);
    }
    return { bucket: params.bucket, storagePath: safePath };
  }

  // Never attempt to write persistent files into Vercel's read-only /var/task filesystem
  if (process.env.VERCEL === "1" || process.env.NODE_ENV === "production") {
    throw new Error(
      "Production storage is not configured. Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables so PDFs and assets persist in Supabase Storage."
    );
  }

  const baseDir = path.resolve(process.cwd(), getDataDir(), "storage", params.bucket);
  const fullPath = path.resolve(baseDir, safePath);
  if (!fullPath.startsWith(baseDir)) {
    throw new Error("Path traversal blocked.");
  }

  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, params.data);
  await fs.writeFile(
    `${fullPath}.meta.json`,
    JSON.stringify({
      mimeType: params.mimeType,
      sizeBytes: params.data.byteLength,
      sha256: crypto.createHash("sha256").update(params.data).digest("hex"),
      createdAt: new Date().toISOString(),
    })
  );

  return { bucket: params.bucket, storagePath: safePath };
}

/**
 * Generates a short-lived signed URL for a private storage object.
 * Caller MUST verify RLS / authorization BEFORE issuing a signed URL!
 */
export async function createPrivateSignedUrl(params: {
  bucket: PrivateBucketName;
  objectPath: string;
  userId: string;
  expiresInSeconds?: number;
}): Promise<string> {
  const safePath = sanitizeStorageKey(params.objectPath);
  const ttl = Math.min(Math.max(params.expiresInSeconds ?? 900, 60), 3600);

  if (isSupabaseCloudConfigured()) {
    const sb = createSupabaseServiceClient();
    if (sb) {
      const { data, error } = await sb.storage
        .from(params.bucket)
        .createSignedUrl(safePath, ttl);
      if (!error && data?.signedUrl) {
        return data.signedUrl;
      }
    }
  }

  const token = await new SignJWT({
    b: params.bucket,
    p: safePath,
    u: params.userId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(getSessionSecretBytes());

  return `/api/storage/signed/${encodeURIComponent(token)}`;
}

export async function readLocalSignedObject(token: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  userId: string;
  bucket: PrivateBucketName;
  objectPath: string;
}> {
  const { payload } = await jwtVerify(token, getSessionSecretBytes());
  const bucket = payload.b as PrivateBucketName;
  const objectPath = sanitizeStorageKey(String(payload.p ?? ""));
  const userId = String(payload.u ?? "");

  if (!ALLOWED_BUCKETS.has(bucket)) {
    throw new Error("Invalid bucket in signed token.");
  }

  const baseDir = path.resolve(process.cwd(), getDataDir(), "storage", bucket);
  const fullPath = path.resolve(baseDir, objectPath);
  if (!fullPath.startsWith(baseDir)) {
    throw new Error("Invalid storage path.");
  }

  const buffer = await fs.readFile(fullPath);
  let mimeType = "application/octet-stream";
  try {
    const metaRaw = await fs.readFile(`${fullPath}.meta.json`, "utf8");
    const meta = JSON.parse(metaRaw) as { mimeType?: string };
    if (meta.mimeType) mimeType = meta.mimeType;
  } catch {
    if (objectPath.endsWith(".pdf")) mimeType = "application/pdf";
    else if (objectPath.endsWith(".png")) mimeType = "image/png";
    else if (objectPath.endsWith(".jpg") || objectPath.endsWith(".jpeg")) {
      mimeType = "image/jpeg";
    }
  }

  return { buffer, mimeType, userId, bucket, objectPath };
}
