import { useEffect, useState } from 'react';

export interface StreetViewPhotoDto {
  id: string;
  lat: number;
  lon: number;
  distanceM: number;
  azimuthDeg: number | null;
  capturedAt: string | null;
  thumbUrl: string;
  imageUrl: string;
  producer: string;
  license: string;
  viewerUrl: string;
}

interface StreetViewResponseDto {
  queryLat: number;
  queryLon: number;
  source: string;
  photos: StreetViewPhotoDto[];
}

interface StreetRefCardProps {
  lat: number;
  lon: number;
  headingRad: number;
  onClose: () => void;
}

export function StreetRefCard({ lat, lon, headingRad, onClose }: StreetRefCardProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<StreetViewPhotoDto[]>([]);
  const [idx, setIdx] = useState(0);

  // Quantize to ~120m cells so riding smoothly doesn't spam Panoramax API
  const qLat = Math.round(lat * 900) / 900;
  const qLon = Math.round(lon * 900) / 900;
  const headingDeg = ((Math.round((headingRad * 180) / Math.PI) % 360) + 360) % 360;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch(
      `/api/streetview?lat=${qLat.toFixed(5)}&lon=${qLon.toFixed(5)}&heading=${headingDeg}`,
      { signal: controller.signal },
    )
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as StreetViewResponseDto;
        setPhotos(data.photos ?? []);
        setIdx(0);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError('Unavailable offline or no nearby photos.');
        setPhotos([]);
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [qLat, qLon]);

  const photo = photos[idx] ?? null;
  const dateLabel = photo?.capturedAt ? photo.capturedAt.slice(0, 10) : null;

  return (
    <div className="street-ref-card glass-panel">
      <div className="street-ref-header">
        <span>Street Ref · Panoramax (CC-BY-SA)</span>
        <button type="button" className="street-ref-close" onClick={onClose} title="Close Street Ref">
          ×
        </button>
      </div>
      {loading && <div className="street-ref-status">Searching open street-level photos…</div>}
      {!loading && error && <div className="street-ref-status">{error}</div>}
      {!loading && !error && !photo && (
        <div className="street-ref-status">No Panoramax photo within 1.2 km here yet.</div>
      )}
      {!loading && photo && (
        <>
          <a href={photo.viewerUrl} target="_blank" rel="noreferrer" className="street-ref-img-wrap">
            <img src={photo.thumbUrl} alt={`Street reference (${photo.distanceM} m away)`} className="street-ref-img" />
          </a>
          <div className="street-ref-meta">
            <span>
              {photo.distanceM.toFixed(0)} m{dateLabel ? ` · ${dateLabel}` : ''} · © {photo.producer}
            </span>
            {photos.length > 1 && (
              <span className="street-ref-nav">
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ padding: '2px 7px', fontSize: 11 }}
                  onClick={() => setIdx((idx - 1 + photos.length) % photos.length)}
                >
                  ‹
                </button>
                <span style={{ fontSize: 10 }}>
                  {idx + 1}/{photos.length}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ padding: '2px 7px', fontSize: 11 }}
                  onClick={() => setIdx((idx + 1) % photos.length)}
                >
                  ›
                </button>
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
