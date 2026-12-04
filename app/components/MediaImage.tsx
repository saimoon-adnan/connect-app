"use client";

import { useEffect, useState, type ImgHTMLAttributes, type SyntheticEvent } from "react";
import { resolveMediaUrl } from "../../lib/media";

const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";

export default function MediaImage({ src, onError, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const source = typeof src === "string" ? src : "";
  const isPrivateB2 = source.startsWith("b2://");
  const [displayUrl, setDisplayUrl] = useState(isPrivateB2 ? TRANSPARENT_PIXEL : source || TRANSPARENT_PIXEL);
  const [retried, setRetried] = useState(false);

  useEffect(() => {
    let active = true;
    setRetried(false);
    if (!source.startsWith("b2://")) {
      setDisplayUrl(source || TRANSPARENT_PIXEL);
      return () => { active = false; };
    }
    setDisplayUrl(TRANSPARENT_PIXEL);
    void resolveMediaUrl(source).then(url => { if (active && url) setDisplayUrl(url); });
    return () => { active = false; };
  }, [source]);

  const handleError = (event: SyntheticEvent<HTMLImageElement>) => {
    if (isPrivateB2 && !retried) {
      setRetried(true);
      void resolveMediaUrl(source, true).then(url => { if (url) setDisplayUrl(url); });
      return;
    }
    onError?.(event);
  };

  return <img {...props} src={displayUrl} onError={handleError} />;
}
