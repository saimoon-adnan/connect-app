"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import type { FeedPost } from "../../../data/mock";
import styles from "./PostMedia.module.css";

export function postPhotos(post: FeedPost): string[] {
  const uploadedPhotos = post.images?.filter(Boolean) ?? [];
  return uploadedPhotos.length ? uploadedPhotos : post.image ? [post.image] : [];
}

export function SelectedPostPhoto({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className={styles.selectedPhoto}>
      {previewUrl && <img className={styles.selectedPhotoImage} src={previewUrl} alt={file.name} />}
      <button type="button" className={styles.removeSelectedPhoto} aria-label={"Remove " + file.name} onClick={onRemove}>
        <X size={14} />
      </button>
    </div>
  );
}

export function SelectedPostPhotoUrl({ url, onRemove }: { url: string; onRemove: () => void }) {
  return (
    <div className={styles.selectedPhoto}>
      <img className={styles.selectedPhotoImage} src={url} alt="Post photo" />
      <button type="button" className={styles.removeSelectedPhoto} aria-label="Remove photo" onClick={onRemove}>
        <X size={14} />
      </button>
    </div>
  );
}

export function PostMedia({ post, onOpen }: { post: FeedPost; onOpen: (post: FeedPost) => void }) {
  const photos = postPhotos(post);
  if (!photos.length) return null;

  if (photos.length === 1) {
    return (
      <div className={styles.media}>
        <button type="button" className={styles.singlePhoto} onClick={() => onOpen(post)} aria-label="View post photo">
          <img className={styles.photo} src={photos[0]} alt="Post photo" loading="lazy" decoding="async" />
        </button>
      </div>
    );
  }

  return (
    <div className={styles.mediaGrid + (photos.length === 2 ? " " + styles.mediaGridTwo : "")}>
      {photos.slice(0, 3).map((src, index) => {
        const hasMorePhotos = photos.length > 3 && index === 2;
        const label = hasMorePhotos
          ? "View " + (photos.length - 3) + " more photos"
          : "View photo " + (index + 1);

        return (
          <button type="button" className={styles.photoTile} key={src + "-" + index} onClick={() => onOpen(post)} aria-label={label}>
            <img className={styles.photoTileImage} src={src} alt={"Post photo " + (index + 1)} loading="lazy" decoding="async" />
            {hasMorePhotos && <span className={styles.morePhotos}>+{photos.length - 3}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function PostPhotoGallery({ post, onClose }: { post: FeedPost; onClose: () => void }) {
  const photos = postPhotos(post);

  return (
    <div className={styles.viewerBackdrop} onMouseDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className={styles.viewer} role="dialog" aria-modal="true" aria-label="Post photos">
        <div className={styles.viewerHeader}>
          <b>Photos <span>{photos.length}</span></b>
          <button type="button" className="icon-btn" aria-label="Close photos" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className={styles.viewerGrid}>
          {photos.map((src, index) => (
            <img className={styles.viewerImage} key={src + "-" + index} src={src} alt={"Post photo " + (index + 1)} loading="lazy" decoding="async" />
          ))}
        </div>
      </section>
    </div>
  );
}
export function PostUploadStatus({ completed, total, stage }: {
  completed: number;
  total: number;
  stage: "uploading" | "saving";
}) {
  const progress = total ? Math.round((completed / total) * 100) : 0;
  const label = stage === "saving" ? "Saving post…" : `Uploading photos · ${completed} of ${total}`;

  return (
    <div className={styles.uploadStatus} role="status" aria-live="polite">
      <div className={styles.uploadStatusLabel}>
        <LoaderCircle className={styles.uploadSpinner} size={16} aria-hidden="true" />
        <span>{label}</span>
      </div>
      <div className={styles.uploadTrack}>
        <span className={styles.uploadProgress} style={{ width: `${stage === "saving" ? 100 : progress}%` }} />
      </div>
    </div>
  );
}