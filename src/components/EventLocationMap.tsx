import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useMapsLibrary,
  useMap,
  useApiLoadingStatus,
  APILoadingStatus,
} from '@vis.gl/react-google-maps';
import { MapPin, ExternalLink } from 'lucide-react';

interface ResolvedPlace {
  lat: number;
  lng: number;
  displayName: string;
  formattedAddress: string;
  viewport?: google.maps.LatLngBoundsLiteral;
}

// Session-scoped cache keyed by normalized query string (avoid `new Map()` since `Map` is shadowed)
const resolvedLocationCache: Record<string, ResolvedPlace> = {};

function isQuotaError(err: unknown): boolean {
  const msg = String((err as { message?: string; status?: string })?.message || err || '');
  const status = String((err as { status?: string })?.status || '');
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('QuotaExceeded') ||
    msg.includes('429') ||
    status === 'RESOURCE_EXHAUSTED' ||
    status === 'OVER_QUERY_LIMIT'
  );
}

function MapViewportSync({ viewport }: { viewport?: google.maps.LatLngBoundsLiteral }) {
  const map = useMap();
  useEffect(() => {
    if (map && viewport) {
      map.fitBounds(viewport);
    }
  }, [map, viewport]);
  return null;
}

export function EventLocationMap({
  query,
  label,
}: {
  query: string;
  label?: string;
}) {
  const placesLib = useMapsLibrary('places');
  const apiStatus = useApiLoadingStatus();
  const normalizedQuery = query.trim();

  const [resolved, setResolved] = useState<ResolvedPlace | null>(() => {
    return normalizedQuery ? resolvedLocationCache[normalizedQuery] || null : null;
  });
  const [loading, setLoading] = useState<boolean>(() => {
    return Boolean(normalizedQuery && !resolvedLocationCache[normalizedQuery]);
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState<boolean>(false);
  const [markerEl, setMarkerEl] = useState<google.maps.marker.AdvancedMarkerElement | null>(null);

  const markerRef = useCallback((m: google.maps.marker.AdvancedMarkerElement | null) => {
    setMarkerEl(m);
  }, []);

  const inFlightRef = useRef<{ key: string; promise: Promise<ResolvedPlace | null> } | null>(null);
  const lastFetchedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (apiStatus === APILoadingStatus.AUTH_FAILURE || apiStatus === APILoadingStatus.FAILED) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      setLoading(false);
      setErrorMsg('Unable to load interactive map right now.');
    }
  }, [apiStatus]);

  useEffect(() => {
    if (!normalizedQuery) {
      setResolved(null);
      setLoading(false);
      return;
    }

    const cached = resolvedLocationCache[normalizedQuery];
    if (cached) {
      setResolved(cached);
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    if (!placesLib) return;
    if (lastFetchedKeyRef.current === normalizedQuery) return;

    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    let promise: Promise<ResolvedPlace | null>;
    if (inFlightRef.current && inFlightRef.current.key === normalizedQuery) {
      promise = inFlightRef.current.promise;
    } else {
      promise = placesLib.Place.searchByText({
        textQuery: normalizedQuery,
        fields: ['displayName', 'formattedAddress', 'location', 'viewport'],
        maxResultCount: 1,
        language: 'en',
        region: 'us',
        internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
      }).then(({ places }) => {
        const match = places?.[0];
        if (!match || !match.location) return null;
        const lat = typeof match.location.lat === 'function' ? match.location.lat() : Number(match.location.lat);
        const lng = typeof match.location.lng === 'function' ? match.location.lng() : Number(match.location.lng);
        const viewport = match.viewport ? match.viewport.toJSON() : undefined;
        return {
          lat,
          lng,
          displayName: match.displayName || label || normalizedQuery,
          formattedAddress: match.formattedAddress || normalizedQuery,
          viewport,
        };
      });
      inFlightRef.current = { key: normalizedQuery, promise };
    }

    promise
      .then((placeData) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = normalizedQuery;
        if (inFlightRef.current?.key === normalizedQuery) {
          inFlightRef.current = null;
        }
        if (placeData) {
          resolvedLocationCache[normalizedQuery] = placeData;
          setResolved(placeData);
          setErrorMsg(null);
        } else {
          setResolved(null);
          setErrorMsg('Map preview unavailable for this address.');
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = normalizedQuery;
        if (inFlightRef.current?.key === normalizedQuery) {
          inFlightRef.current = null;
        }
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setResolved(null);
        setLoading(false);
        setErrorMsg('Unable to load map preview right now.');
      });

    return () => {
      cancelled = true;
    };
  }, [placesLib, normalizedQuery, label]);

  const externalMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(normalizedQuery)}`;

  return (
    <div className="mt-2 space-y-2">
      <div className="relative w-full h-[220px] rounded-xl overflow-hidden border border-slate-200/90 dark:border-zinc-800 shadow-xs bg-slate-100 dark:bg-zinc-850">
        {loading && !resolved && (
          <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-slate-500">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
            <span>Loading map...</span>
          </div>
        )}

        {!loading && errorMsg && !resolved && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-slate-500">
            <MapPin className="h-5 w-5 text-slate-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {resolved && (
          <GoogleMap
            mapId="DEMO_MAP_ID"
            defaultCenter={{ lat: resolved.lat, lng: resolved.lng }}
            defaultZoom={15}
            gestureHandling="cooperative"
            disableDefaultUI={false}
            streetViewControl={false}
            mapTypeControl={false}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            style={{ width: '100%', height: '100%' }}
          >
            <MapViewportSync viewport={resolved.viewport} />
            <AdvancedMarker
              ref={markerRef}
              position={{ lat: resolved.lat, lng: resolved.lng }}
              title={resolved.displayName}
              onClick={() => setInfoOpen((prev) => !prev)}
            >
              <Pin background="#0284c7" borderColor="#0369a1" glyphColor="#ffffff" />
            </AdvancedMarker>
            {infoOpen && markerEl && (
              <InfoWindow anchor={markerEl} onCloseClick={() => setInfoOpen(false)}>
                <div className="max-w-[210px] p-0.5 text-slate-900">
                  <p className="text-xs font-bold leading-snug">{resolved.displayName}</p>
                  <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">{resolved.formattedAddress}</p>
                </div>
              </InfoWindow>
            )}
          </GoogleMap>
        )}
      </div>

      <div className="flex items-center justify-end">
        <a
          href={externalMapsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs font-semibold text-sky-600 hover:text-sky-700 hover:underline"
        >
          <span>Open in Google Maps</span>
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
}
