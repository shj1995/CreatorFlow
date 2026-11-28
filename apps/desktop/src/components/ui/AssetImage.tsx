import React, { useEffect, useState } from 'react';

interface AssetImageProps {
  /** Direct local API asset endpoint (e.g. http://127.0.0.1:28650/api/v1/works/:id/asset/cover_landscape) */
  assetUrl?: string | null;
  /** External fallback HTTP(S) URL */
  externalUrl?: string | null;
  /** Optional Bearer API key for authenticated local asset streaming */
  apiKey?: string;
  /** Cache-buster string (e.g. updatedAt or asset path) */
  cacheKey?: string;
  alt: string;
  className?: string;
  fallback?: React.ReactNode;
}

/**
 * Memory-safe image component that supports Bearer-authenticated local asset endpoints
 * (using Blob Object URLs cleanly revoked on unmount) as well as direct public URLs.
 */
export function AssetImage({
  assetUrl,
  externalUrl,
  apiKey,
  cacheKey,
  alt,
  className = '',
  fallback,
}: AssetImageProps) {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);

    async function load() {
      if (assetUrl) {
        const urlWithBust = cacheKey
          ? `${assetUrl}${assetUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(cacheKey)}`
          : assetUrl;

        // If Bearer auth is configured, fetch via Authorization header and wrap in ObjectURL
        if (apiKey && apiKey.trim()) {
          try {
            const resp = await fetch(urlWithBust, {
              headers: { Authorization: `Bearer ${apiKey.trim()}` },
            });
            if (resp.ok) {
              const blob = await resp.blob();
              if (!active) return;
              objectUrl = URL.createObjectURL(blob);
              setResolvedSrc(objectUrl);
              return;
            }
          } catch {
            // Fall through to externalUrl
          }
        } else {
          if (active) setResolvedSrc(urlWithBust);
          return;
        }
      }

      if (externalUrl && active) {
        setResolvedSrc(externalUrl);
      } else if (active) {
        setResolvedSrc(null);
      }
    }

    load();

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [assetUrl, externalUrl, apiKey, cacheKey]);

  if (!resolvedSrc || failed) {
    return <>{fallback ?? null}</>;
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={className}
      loading="lazy"
      onError={() => {
        if (externalUrl && resolvedSrc !== externalUrl) {
          setResolvedSrc(externalUrl);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}
