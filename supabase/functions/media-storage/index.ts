import { createClient } from "npm:@supabase/supabase-js@2";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "npm:@aws-sdk/client-s3@3";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function required(name: string) {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing function secret: ${name}`);
  return value;
}

function safeObjectKey(value: unknown, userId: string) {
  if (typeof value !== "string" || value.length > 512 || value.startsWith("/") || value.includes("..")) return null;
  const parts = value.split("/");
  if (parts[0] !== userId || parts.some(part => !part || part.includes("\\"))) return null;
  if (!(parts.length === 2 && ["avatar-", "cover-"].some(prefix => parts[1].startsWith(prefix))) &&
      !(parts.length === 3 && ["posts", "stories", "videos"].includes(parts[1])) &&
      !(parts.length === 3 && parts[1] === "servers" && (parts[2].startsWith("icon-") || parts[2].startsWith("banner-")))) return null;
  return value;
}

function extension(contentType: string) {
  return ({
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/webm": "webm",
  } as Record<string, string>)[contentType];
}

function keyFor(userId: string, kind: string, ext: string) {
  const id = crypto.randomUUID();
  if (kind === "avatar" || kind === "cover") return `${userId}/${kind}-${id}.${ext}`;
  if (kind === "post") return `${userId}/posts/${id}.${ext}`;
  if (kind === "story") return `${userId}/stories/${id}.${ext}`;
  if (kind === "server-icon") return `${userId}/servers/icon-${id}.${ext}`;
  if (kind === "server-banner") return `${userId}/servers/banner-${id}.${ext}`;
  if (kind === "video") return `${userId}/videos/${id}.${ext}`;
  return null;
}

function encodedKey(key: string) {
  return key.split("/").map(encodeURIComponent).join("/");
}

function keyFromStoredUrl(value: unknown, bucket: string) {
  const prefix = `b2://${bucket}/`;
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  try { return decodeURIComponent(value.slice(prefix.length)); } catch { return null; }
}

function readableObjectKey(value: string) {
  const parts = value.split("/");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parts[0] ?? "")) return false;
  if (parts.some(part => !part || part.includes("\\") || part === "." || part === "..")) return false;
  return (parts.length === 2 && /^(avatar|cover)-[0-9a-f-]+\.(jpg|png|webp|gif)$/i.test(parts[1])) ||
    (parts.length === 3 && ["posts", "stories", "videos"].includes(parts[1]) && /^[0-9a-f-]+\.(jpg|png|webp|gif|mp4|webm)$/i.test(parts[2])) ||
    (parts.length === 3 && parts[1] === "servers" && /^(icon|banner)-[0-9a-f-]+\.(jpg|png|webp)$/i.test(parts[2]));
}

async function ownedGroup(supabase: ReturnType<typeof createClient>, userId: string, groupId: unknown) {
  if (typeof groupId !== "string" || groupId.length > 80) return null;
  const { data: profile } = await supabase.from("profiles").select("id").eq("auth_user_id", userId).maybeSingle();
  if (!profile) return null;
  const { data: group } = await supabase.from("groups").select("id,owner_id,icon_url,image_url").eq("id", groupId).maybeSingle();
  return group?.owner_id === profile.id ? group : null;
}

async function deleteVersions(s3: S3Client, bucket: string, prefix: string, exact: boolean) {
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  do {
    const page = await s3.send(new ListObjectVersionsCommand({
      Bucket: bucket,
      Prefix: prefix,
      KeyMarker: keyMarker,
      VersionIdMarker: versionIdMarker,
      MaxKeys: 1000,
    }));
    const entries = [
      ...(page.Versions ?? []).map(item => ({ Key: item.Key, VersionId: item.VersionId })),
      ...(page.DeleteMarkers ?? []).map(item => ({ Key: item.Key, VersionId: item.VersionId })),
    ].filter(item => item.Key && item.VersionId && (!exact || item.Key === prefix));
    for (let i = 0; i < entries.length; i += 1000) {
      const result = await s3.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: entries.slice(i, i + 1000).map(item => ({ Key: item.Key, VersionId: item.VersionId })), Quiet: false },
      }));
      if (result.Errors?.length) throw new Error("Backblaze could not delete every media version.");
    }
    if (!page.IsTruncated) break;
    keyMarker = page.NextKeyMarker;
    versionIdMarker = page.NextVersionIdMarker;
  } while (keyMarker);
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  try {
    const authorization = request.headers.get("Authorization");
    if (!authorization) return reply(401, { error: "Sign in is required." });

    const supabaseUrl = required("SUPABASE_URL");
    const supabaseKey = required("SUPABASE_ANON_KEY");
    const supabase = createClient(supabaseUrl, supabaseKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return reply(401, { error: "Your session expired. Please sign in again." });

    const body = await request.json().catch(() => null) as { action?: string; kind?: string; contentType?: string; size?: number; objectKey?: string; groupId?: string; mediaUrl?: string; mediaUrls?: string[] } | null;
    if (!body) return reply(400, { error: "Invalid request." });
    const action = body.action;

    const bucket = required("B2_BUCKET_NAME");
    const s3 = new S3Client({
      endpoint: required("B2_S3_ENDPOINT"),
      region: required("B2_REGION"),
      forcePathStyle: true,
      credentials: { accessKeyId: required("B2_KEY_ID"), secretAccessKey: required("B2_APPLICATION_KEY") },
    });

    if (action === "sign-upload") {
      const kind = body.kind ?? "";
      const contentType = body.contentType ?? "";
      const ext = extension(contentType);
      const imageKind = ["avatar", "cover", "post", "story", "server-icon", "server-banner"].includes(kind);
      const videoKind = kind === "video" && ["video/mp4", "video/webm"].includes(contentType);
      const size = Number(body.size);
      if (!ext || (!imageKind && !videoKind) || !Number.isFinite(size) || size <= 0 || size > (videoKind ? 100 : kind === "post" ? 20 : 5) * 1024 * 1024) {
        return reply(400, { error: "Unsupported media type or file size." });
      }
      const objectKey = keyFor(user.id, kind, ext);
      if (!objectKey) return reply(400, { error: "Unsupported media type." });
      const command = new PutObjectCommand({ Bucket: bucket, Key: objectKey, ContentType: contentType, ContentLength: size, CacheControl: "private, max-age=300" });
      const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 120 });
      return reply(200, {
        uploadUrl,
        objectKey,
        mediaUrl: `b2://${bucket}/${encodedKey(objectKey)}`,
        headers: { "Content-Type": contentType, "Cache-Control": "private, max-age=300" },
      });
    }

    if (action === "sign-download") {
      if (!Array.isArray(body.mediaUrls) || body.mediaUrls.length > 100) return reply(400, { error: "Send up to 100 media references." });
      const signedUrls: Record<string, string> = {};
      await Promise.all(body.mediaUrls.map(async mediaUrl => {
        const objectKey = keyFromStoredUrl(mediaUrl, bucket);
        if (!objectKey || !readableObjectKey(objectKey)) return;
        const command = new GetObjectCommand({ Bucket: bucket, Key: objectKey, ResponseCacheControl: "private, max-age=300" });
        signedUrls[mediaUrl] = await getSignedUrl(s3, command, { expiresIn: 600 });
      }));
      return reply(200, { signedUrls });
    }

    if (action === "delete") {
      const objectKey = safeObjectKey(body.objectKey, user.id);
      if (!objectKey) return reply(403, { error: "You cannot delete this media object." });
      await deleteVersions(s3, bucket, objectKey, true);
      return reply(200, { deleted: true });
    }

    if (action === "delete-group-media") {
      const group = await ownedGroup(supabase, user.id, body.groupId);
      const objectKey = keyFromStoredUrl(body.mediaUrl, bucket);
      if (!group || !objectKey || !/^([0-9a-f-]{36})\/servers\/(icon|banner)-[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(objectKey)) {
        return reply(403, { error: "You cannot delete this group media." });
      }
      const currentlyAttached = objectKey === keyFromStoredUrl(group.icon_url, bucket) || objectKey === keyFromStoredUrl(group.image_url, bucket);
      const uploadedByCaller = objectKey.startsWith(`${user.id}/servers/`);
      if (!currentlyAttached && !uploadedByCaller) {
        return reply(403, { error: "The media is not attached to this group." });
      }
      await deleteVersions(s3, bucket, objectKey, true);
      return reply(200, { deleted: true });
    }

    if (action === "delete-group") {
      const group = await ownedGroup(supabase, user.id, body.groupId);
      if (!group) return reply(403, { error: "Only the current group owner can delete its media." });
      const keys = [group.icon_url, group.image_url]
        .map(value => keyFromStoredUrl(value, bucket))
        .filter((key): key is string => !!key && /^([0-9a-f-]{36})\/servers\/(icon|banner)-[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(key));
      for (const objectKey of new Set(keys)) await deleteVersions(s3, bucket, objectKey, true);
      return reply(200, { deleted: true });
    }

    if (action === "delete-user") {
      await deleteVersions(s3, bucket, `${user.id}/`, false);
      return reply(200, { deleted: true });
    }

    return reply(400, { error: "Unknown media action." });
  } catch (cause) {
    console.error("Media storage request failed", cause instanceof Error ? cause.message : "unknown error");
    return reply(500, { error: "Media storage is temporarily unavailable." });
  }
});
