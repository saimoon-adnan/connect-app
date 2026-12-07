export const MAX_POST_PHOTOS = 10;
export const MAX_POST_PHOTO_BYTES = 20 * 1024 * 1024;

const ALLOWED_POST_PHOTO_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export function isSupportedPostPhotoType(type: string): boolean {
  return ALLOWED_POST_PHOTO_TYPES.has(type);
}

export type PostPhotoSelection = {
  files: File[];
  rejectedType: number;
  rejectedSize: number;
  rejectedCount: number;
};

export function addPostPhotoFiles(
  current: File[],
  incoming: File[],
  totalLimit = MAX_POST_PHOTOS,
): PostPhotoSelection {
  const supported: File[] = [];
  let rejectedType = 0;
  let rejectedSize = 0;

  for (const file of incoming) {
    if (!isSupportedPostPhotoType(file.type)) rejectedType += 1;
    else if (file.size > MAX_POST_PHOTO_BYTES) rejectedSize += 1;
    else supported.push(file);
  }

  const room = Math.max(0, totalLimit - current.length);
  const additions = supported.slice(0, room);
  return {
    files: [...current, ...additions],
    rejectedType,
    rejectedSize,
    rejectedCount: supported.length - additions.length,
  };
}

export function postPhotoSelectionMessage(selection: PostPhotoSelection): string | null {
  const messages: string[] = [];
  if (selection.rejectedType) messages.push("Unsupported photos were skipped. Choose JPG, PNG, WebP, or GIF.");
  if (selection.rejectedSize) messages.push("Photos over 20 MB were skipped.");
  if (selection.rejectedCount) messages.push("You can add up to 10 photos per post.");
  return messages.length ? messages.join(" ") : null;
}