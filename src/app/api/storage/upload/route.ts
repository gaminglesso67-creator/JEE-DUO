import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import {
  createPrivateSignedUrl,
  uploadPrivateObject,
  type PrivateBucketName,
} from "@/lib/storage/private-storage";

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    const bucket = String(form.get("bucket") ?? "exam-papers") as PrivateBucketName;
    const testVersionId = form.get("testVersionId")
      ? String(form.get("testVersionId"))
      : null;
    const fileType = form.get("fileType") ? String(form.get("fileType")) : null;
    const pageCount = form.get("pageCount")
      ? Number(form.get("pageCount"))
      : null;

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file provided." }, { status: 400 });
    }

    // Only administrator may upload to examination buckets; members may upload own avatar
    if (bucket !== "avatars" && !user.isAdmin) {
      return NextResponse.json(
        { error: "FORBIDDEN: Only administrators may upload examination files." },
        { status: 403 }
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const safeExt =
      file.name
        .split(".")
        .pop()
        ?.replace(/[^a-zA-Z0-9]/g, "")
        .slice(0, 10) || "bin";
    const objectKey =
      bucket === "avatars"
        ? `${user.id}/avatar-${Date.now()}.${safeExt}`
        : `${testVersionId ?? "drafts"}/${Date.now()}-${crypto
            .randomBytes(4)
            .toString("hex")}.${safeExt}`;

    const uploaded = await uploadPrivateObject({
      bucket,
      objectPath: objectKey,
      data: bytes,
      mimeType: file.type || "application/octet-stream",
    });

    if (testVersionId && fileType && user.isAdmin) {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `INSERT INTO public.test_files (
             test_version_id, file_type, original_filename, mime_type,
             file_size_bytes, bucket_name, storage_path, page_count, uploaded_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            testVersionId,
            fileType,
            file.name,
            file.type || "application/pdf",
            bytes.byteLength,
            uploaded.bucket,
            uploaded.storagePath,
            pageCount && Number.isFinite(pageCount) ? pageCount : null,
            user.id,
          ]
        );
      });
    }

    const signedUrl = await createPrivateSignedUrl({
      bucket: uploaded.bucket,
      objectPath: uploaded.storagePath,
      userId: user.id,
      expiresInSeconds: 1800,
    });

    return NextResponse.json({
      bucket: uploaded.bucket,
      storagePath: uploaded.storagePath,
      signedUrl,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Upload failed." },
      { status: 400 }
    );
  }
}
