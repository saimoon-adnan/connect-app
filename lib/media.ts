"use client";

import { createClient } from "./supabase/client";

const LEGACY_PUBLIC_MARKER = "/storage/v1/object/public/profile-media/";
const USER_ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE_B2_PREFIX = "b2://";
const signedMediaCache = new Map<string, { url: string; expiresAt: number }>();
const pendingMedia = new Map<string, Array<(url: string) => void>>();
let mediaBatchTimer: ReturnType<typeof setTimeout> | null = null;

export type MediaKind = "avatar" | "cover" | "post" | "story" | "server-icon" | "server-banner" | "video";

function extensionFor(type: string) {
  return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm" } as Record<string, string>)[type];
}

function legacyFolder(kind: MediaKind) {
  if (kind === "post") return "posts";
  if (kind === "story") return "stories";
  if (kind === "video") return "videos";
  if (kind === "server-icon") return "servers/icon";
  if (kind === "server-banner") return "servers/banner";
  return kind;
}

async function optimizeImage(file: File, kind: MediaKind): Promise<File> {
  if ((file.type !== "image/jpeg" && file.type !== "image/webp") || file.size < 400 * 1024 || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxDimension = kind === "avatar" || kind === "server-icon" ? 1200 : 2048;
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.type === "image/webp") { bitmap.close(); return file; }
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) { bitmap.close(); return file; }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.9));
    if (!blob || blob.size >= file.size * 0.92) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.webp`, { type: "image/webp", lastModified: file.lastModified });
  } catch {
    return file;
  }
}

function legacyUploadPath(userId: string, kind: MediaKind, file: File) {
  const ext = extensionFor(file.type) ?? "jpg";
  const folder = legacyFolder(kind);
  const name = `${crypto.randomUUID()}.${ext}`;
  if (kind === "avatar" || kind === "cover") return `${userId}/${kind}-${name}`;
  if (kind === "server-icon" || kind === "server-banner") return `${userId}/${folder}-${name}`;
  return `${userId}/${folder}/${name}`;
}

export async function uploadMedia(input: File, kind: MediaKind): Promise<string> {
  const isVideo = kind === "video";
  const file = isVideo ? input : await optimizeImage(input, kind);
  const allowed = isVideo ? ["video/mp4", "video/webm"] : ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowed.includes(file.type)) throw new Error(isVideo ? "Choose an MP4 or WebM video." : "Choose a supported image file.");
  if (file.size > (isVideo ? 100 : kind === "post" ? 20 : 5) * 1024 * 1024) throw new Error(isVideo ? "Videos must be 100 MB or smaller." : kind === "post" ? "Post images must be 20 MB or smaller." : "Images must be 5 MB or smaller.");

  const supabase = createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw userError ?? new Error("Your session expired. Please sign in again.");

  if (process.env.NEXT_PUBLIC_MEDIA_STORAGE_MODE !== "b2") {
    const path = legacyUploadPath(user.id, kind, file);
    const { error } = await supabase.storage.from("profile-media").upload(path, file, { contentType: file.type, upsert: false });
    if (error) throw error;
    return supabase.storage.from("profile-media").getPublicUrl(path).data.publicUrl;
  }

  const { data, error } = await supabase.functions.invoke("media-storage", {
    body: { action: "sign-upload", kind, contentType: file.type, size: file.size },
  });
  if (error || !data?.uploadUrl || !data?.mediaUrl) throw error ?? new Error("Could not prepare the media upload.");
  const response = await fetch(data.uploadUrl as string, {
    method: "PUT",
    headers: data.headers as Record<string, string>,
    body: file,
  });
  if (!response.ok) throw new Error(`Media upload failed (${response.status}).`);
  return data.mediaUrl as string;
}

function objectKeyFromUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "b2:") {
      if (!parsed.hostname || parsed.hostname.includes("..")) return null;
      const key = decodeURIComponent(parsed.pathname).replace(/^\//, "");
      return key || null;
    }
    const path = decodeURIComponent(new URL(value).pathname).split("/").filter(Boolean);
    const ownerIndex = path.findIndex(part => USER_ID_SEGMENT.test(part));
    if (ownerIndex < 0 || ownerIndex === path.length - 1) return null;
    return path.slice(ownerIndex).join("/");
  } catch {
    return null;
  }
}

async function flushMediaBatch() {
  mediaBatchTimer = null;
  const batch = [...pendingMedia.entries()].slice(0, 100);
  for (const [mediaUrl] of batch) pendingMedia.delete(mediaUrl);
  if (!batch.length) return;
  const { data, error } = await createClient().functions.invoke("media-storage", {
    body: { action: "sign-download", mediaUrls: batch.map(([mediaUrl]) => mediaUrl) },
  });
  const signedUrls = !error && data?.signedUrls && typeof data.signedUrls === "object" ? data.signedUrls as Record<string, string> : {};
  for (const [mediaUrl, resolveList] of batch) {
    const signedUrl = signedUrls[mediaUrl];
    if (signedUrl) signedMediaCache.set(mediaUrl, { url: signedUrl, expiresAt: Date.now() + 8 * 60_000 });
    for (const resolve of resolveList) resolve(signedUrl ?? "");
  }
  if (pendingMedia.size) mediaBatchTimer = setTimeout(() => void flushMediaBatch(), 0);
}

export function resolveMediaUrl(value: string, forceRefresh = false): Promise<string> {
  if (!value.startsWith(PRIVATE_B2_PREFIX)) return Promise.resolve(value);
  if (forceRefresh) signedMediaCache.delete(value);
  const cached = signedMediaCache.get(value);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.url);
  return new Promise(resolve => {
    pendingMedia.set(value, [...(pendingMedia.get(value) ?? []), resolve]);
    if (!mediaBatchTimer) mediaBatchTimer = setTimeout(() => void flushMediaBatch(), 25);
  });
}

export async function removeMediaUrl(value: string | null | undefined) {
  if (!value) return;
  const supabase = createClient();
  if (value.includes(LEGACY_PUBLIC_MARKER)) {
    const objectPath = decodeURIComponent(value.split(LEGACY_PUBLIC_MARKER)[1].split(/[?#]/)[0]);
    const { error } = await supabase.storage.from("profile-media").remove([objectPath]);
    if (error) throw error;
    return;
  }
  const objectKey = objectKeyFromUrl(value);
  if (!objectKey) return;
  const { error } = await supabase.functions.invoke("media-storage", { body: { action: "delete", objectKey } });
  if (error) throw error;
}

export async function removeGroupMediaUrl(groupId: string, value: string | null | undefined) {
  if (!value) return;
  if (value.includes(LEGACY_PUBLIC_MARKER)) {
    const objectPath = decodeURIComponent(value.split(LEGACY_PUBLIC_MARKER)[1].split(/[?#]/)[0]);
    const { data: { user } } = await createClient().auth.getUser();
    if (user && objectPath.startsWith(`${user.id}/servers/`)) await removeMediaUrl(value);
    return;
  }
  if (!objectKeyFromUrl(value)) return;
  const { error } = await createClient().functions.invoke("media-storage", { body: { action: "delete-group-media", groupId, mediaUrl: value } });
  if (error) throw error;
}

export async function removeMyB2Media() {
  if (process.env.NEXT_PUBLIC_MEDIA_STORAGE_MODE !== "b2") return;
  const { error } = await createClient().functions.invoke("media-storage", { body: { action: "delete-user" } });
  if (error) throw error;
}
