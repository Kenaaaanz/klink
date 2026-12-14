import React from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';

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
  const mapBackground = theme === 'light' ? '#F7F4FC' : '#100E17';
  return (
    <View style={[styles.container, fullScreen && styles.fullScreenContainer, { backgroundColor: mapBackground }]}>
      <WebView
        originWhitelist={['*']}
        source={{ html: createLeafletDocument(heat, venues, { selectable, selectedLocation, focusLocation, theme }) }}
        javaScriptEnabled
        domStorageEnabled
        onMessage={(event) => {
          try {
            const data = JSON.parse(event.nativeEvent.data) as {
              type?: string;
              eventId?: number;
              kind?: 'venue' | 'event';
              id?: number;
              url?: string;
              latitude?: number;
              longitude?: number;
            };
            if (data.type === 'location-selected' && onLocationSelected
              && typeof data.latitude === 'number' && typeof data.longitude === 'number') {
              onLocationSelected({ latitude: data.latitude, longitude: data.longitude });
            } else if (data.type === 'ticket-click' && onTicketClick && typeof data.eventId === 'number') {
              onTicketClick(data.eventId);
            } else if (data.type === 'favorite-toggle' && onFavoriteToggle
              && (data.kind === 'venue' || data.kind === 'event') && typeof data.id === 'number') {
              onFavoriteToggle(data.kind, data.id);
            } else if (data.type === 'social-click' && onSocialLink && typeof data.url === 'string') {
              onSocialLink(data.url);
            }
          } catch {
            return;
          }
        }}
        style={[styles.webView, fullScreen && styles.fullScreenWebView, { backgroundColor: mapBackground }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { height: 390, overflow: 'hidden', borderRadius: 18, backgroundColor: '#191623' },
  webView: { backgroundColor: '#191623' },
  fullScreenContainer: { flex: 1, height: undefined, borderRadius: 0 },
  fullScreenWebView: { flex: 1 },
});
