import React, { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { createLeafletDocument, HeatPoint, HeatVenue, MapLocation } from './leafletDocument';

export default function LeafletMap({
  heat,
  venues,
  selectable = false,
  selectedLocation = null,
  focusLocation = null,
  onLocationSelected,
  onTicketClick,
  onFavoriteToggle,
  onSocialLink,
  theme = 'dark',
  fullScreen = false,
}: {
  heat: HeatPoint[];
  venues: HeatVenue[];
  selectable?: boolean;
  selectedLocation?: MapLocation | null;
  focusLocation?: MapLocation | null;
  onLocationSelected?: (location: MapLocation) => void;
  onTicketClick?: (eventId: number) => void;
  onFavoriteToggle?: (kind: 'venue' | 'event', id: number) => void;
  onSocialLink?: (url: string) => void;
  theme?: 'light' | 'dark';
  fullScreen?: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || !event.data || event.data.type !== 'location-selected') {
        if (event.source === frameRef.current?.contentWindow && event.data?.type === 'ticket-click'
          && typeof event.data.eventId === 'number') {
          onTicketClick?.(event.data.eventId);
        } else if (event.source === frameRef.current?.contentWindow && event.data?.type === 'favorite-toggle'
          && (event.data.kind === 'venue' || event.data.kind === 'event')
          && typeof event.data.id === 'number') {
          onFavoriteToggle?.(event.data.kind, event.data.id);
        } else if (event.source === frameRef.current?.contentWindow && event.data?.type === 'social-click'
          && typeof event.data.url === 'string') {
          onSocialLink?.(event.data.url);
        }
        return;
      }
      if (typeof event.data.latitude === 'number' && typeof event.data.longitude === 'number') {
        onLocationSelected?.({ latitude: event.data.latitude, longitude: event.data.longitude });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onLocationSelected, onTicketClick, onFavoriteToggle, onSocialLink]);

  return (
    <View style={[styles.container, fullScreen && styles.fullScreenContainer]}>
      <iframe
        title="Klink! venue and event map"
        ref={frameRef}
        srcDoc={createLeafletDocument(heat, venues, { selectable, selectedLocation, focusLocation, theme })}
        style={styles.frame}
        sandbox="allow-scripts allow-same-origin"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { height: 390, overflow: 'hidden', borderRadius: 18, backgroundColor: '#191623' },
  fullScreenContainer: { flex: 1, height: undefined, borderRadius: 0 },
  frame: { width: '100%', height: '100%', borderWidth: 0 },
});
