import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { apiUrl } from '../lib/api';

interface ProtectedImageProps {
  filename: string;
  alt: string;
  adminToken?: string | null;
  sessionToken?: string | null;
  className?: string;
  onClick?: () => void;
}

export function ProtectedImage({
  filename,
  alt,
  adminToken,
  sessionToken,
  className = '',
  onClick,
}: ProtectedImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setFailed(false);
    setObjectUrl(null);

    const headers: Record<string, string> = {};
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    } else if (sessionToken) {
      headers['x-session-token'] = sessionToken;
    }

    fetch(apiUrl(`/api/proofs/${encodeURIComponent(filename)}`), { headers })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load proof');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [filename, adminToken, sessionToken]);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-zinc-900 text-zinc-500 text-xs gap-1.5 ${className}`}
      >
        <ImageOff className="w-4 h-4" />
        <span>Imagem indisponível</span>
      </div>
    );
  }

  if (!objectUrl) {
    return <div className={`animate-pulse bg-zinc-900 ${className}`} />;
  }

  return (
    <img
      src={objectUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      onClick={onClick}
      className={className}
    />
  );
}
