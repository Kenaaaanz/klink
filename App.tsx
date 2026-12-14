import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import { File as ExpoFile, UploadType } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  NativeModules,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import LeafletMap from './LeafletMap';
import { MapLocation } from './leafletDocument';
import { LEGAL_DOCUMENT_VERSION, privacySections, termsSections } from './legal';

declare const process: { env: { EXPO_PUBLIC_API_URL?: string } };

function getApiUrl() {
  const bundleUrl = (NativeModules.SourceCode as { scriptURL?: string } | undefined)?.scriptURL;
  const isLoopback = (hostname: string) =>
    ['localhost', '127.0.0.1', '::1'].includes(hostname.toLowerCase());
  const getHostname = (value: string) => {
    try {
      return new URL(value.includes('://') ? value : `http://${value}`).hostname;
    } catch {
      return '';
    }
  };
  const runtimeHost =
    Platform.OS === 'web' ? window.location.hostname : getHostname(bundleUrl ?? '');
  const fallbackHost = Platform.OS === 'android' ? '10.0.2.2' : '127.0.0.1';
  const discoveredHost = runtimeHost && !isLoopback(runtimeHost) ? runtimeHost : fallbackHost;
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  const url = new URL(configuredUrl || `http://${discoveredHost}:8000/api`);

  if (isLoopback(url.hostname) && !isLoopback(discoveredHost)) {
    url.hostname = discoveredHost;
  }
  if (!url.port && url.protocol === 'http:') {
    url.port = '8000';
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/api') ? path : `${path}/api`;
  return url.toString().replace(/\/$/, '');
}

const API_URL = getApiUrl();

type UserInfo = {
  username: string;
  email: string;
  date_of_birth: string | null;
  account_type: 'user' | 'establishment';
  visibility: 'everyone' | 'friends' | 'trusted';
  pin_duration_hours: number;
  share_location: boolean;
  current_drink: string;
  trusted_count: number;
  open_to_meet: boolean;
  discovery_radius_km: number;
  bio: string;
  first_name: string;
  last_name: string;
  phone: string;
  profile_photo_url: string;
  preferences: string[];
  stories: OutingPhoto[];
};

type Friend = {
  user_id: number;
  username: string;
  current_drink: string;
  profile_photo_url?: string;
  stories?: OutingPhoto[];
  trusted?: boolean;
};
type OutingPhoto = { id: number; image_url: string; created_at: string; use_for_discover?: boolean };
type DiscoveryMatchInfo = { user_id: number; username: string };
type UserPhoto = { id: number; image_url: string; created_at: string };
type MemberProfileInfo = {
  user_id: number;
  username: string;
  first_name: string;
  last_name: string;
  bio: string;
  profile_photo_url: string;
  current_drink: string;
  location: LocationPin | null;
  photos: UserPhoto[];
  stories: OutingPhoto[];
};
type ChatMessage = {
  id: number;
  sender_id: number;
  sender: string;
  body: string;
  created_at: string;
};
type ConversationSummary = {
  id: number;
  chat_type: 'direct' | 'group';
  title: string;
  participants: { id: number; username: string; profile_photo_url: string; stories: OutingPhoto[] }[];
  last_message: { body: string; sender: string; created_at: string } | null;
  updated_at: string;
  unread_count: number;
};
type Venue = {
  id: number;
  name: string;
  kind: string;
  neighborhood: string;
  address?: string;
  description?: string;
  opening_hours?: string;
  reservation_url?: string;
  amenities?: string[];
  latitude?: number | null;
  longitude?: number | null;
  image_url?: string;
  logo_url?: string;
  media_urls?: string[];
  vibe: string;
  crowd_level: string;
  trending_drink: string;
  is_partner: boolean;
  partner_offer: string;
  fan_count?: number;
};
type LocationPin = {
  username: string;
  latitude: number | null;
  longitude: number | null;
  venue_name: string | null;
  neighborhood: string | null;
  drink: string;
  expires_at: string;
  fuzzed: boolean;
};
type Outing = {
  id: number;
  title: string;
  venue_name: string | null;
  host_name: string;
  member_names: string[];
  is_member: boolean;
  is_active: boolean;
  ends_at: string;
};
type SafetyAlert = { id: number; sender: string; message: string; latitude: number | null; longitude: number | null; created_at: string };
type Dashboard = {
  user: UserInfo;
  friends: Friend[];
  locations: LocationPin[];
  venues: Venue[];
  outings: Outing[];
  safety_alerts: SafetyAlert[];
};

type AuthResponse = { token: string; username: string };
type DiscoveryCard = {
  user_id: number;
  username: string;
  age: number | null;
  bio: string;
  drink: string;
  venue_name: string | null;
  distance_km: number;
  profile_photo_url: string;
  stories: OutingPhoto[];
  discover_photos: string[];
};
type HeatmapData = {
  heat: { latitude: number; longitude: number; activity_level: number }[];
  venues: import('./leafletDocument').HeatVenue[];
  map_events: import('./leafletDocument').HeatVenue[];
  privacy_threshold: number;
};
type EventInfo = {
  id: number;
  title: string;
  description: string;
  venue: number;
  venue_name: string;
  neighborhood: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  organizer_name: string;
  organizer_social_links: Record<string, string>;
  fan_count: number;
  poster_url: string;
  ticket_url: string;
  starts_at: string;
  ends_at: string;
  approval_status: 'pending' | 'approved' | 'rejected';
};
type EstablishmentDashboard = {
  business_name: string;
  contact_email: string;
  contact_phone: string;
  website: string;
  logo_url: string;
  social_links: Record<string, string>;
  artist_bio: string;
  genres: string[];
  fan_count: number;
  establishment_type: string;
  verification_status: 'pending' | 'verified' | 'rejected';
  active_checkins: number;
  active_vouchers: number;
  events: EventInfo[];
  venues: (Venue & {
    address: string;
    description: string;
    image_url: string;
    latitude: number | null;
    longitude: number | null;
    is_active: boolean;
    is_featured: boolean;
    live_checkins: number;
    fan_count: number;
  })[];
};
type FavoriteItem = {
  kind: 'venue' | 'event' | 'artist' | 'organizer';
  id: number;
  name: string;
  subtitle: string;
  image_url: string;
  fan_count: number;
  is_favorited: boolean;
  social_links: Record<string, string>;
  starts_at?: string;
  ticket_url?: string;
};
type FavoritesData = { items: FavoriteItem[]; upcoming_events: EventInfo[] };
type MainSection = 'Tonight' | 'Crew' | 'Safety' | 'Discover' | 'Map' | 'Favorites' | 'Profile' | 'Chat' | 'Member' | 'FavoriteDetail' | 'Calendar';

const mainTabs: { section: MainSection; icon: string }[] = [
  { section: 'Tonight', icon: '⌂' },
  { section: 'Discover', icon: '✦' },
  { section: 'Map', icon: '⌖' },
  { section: 'Favorites', icon: '♥' },
  { section: 'Crew', icon: '♧' },
  { section: 'Safety', icon: '✚' },
  { section: 'Profile', icon: '♙' },
];

function toLocalDateTimeInput(value: string) {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function api<T>(path: string, token?: string, method = 'GET', body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Token ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    const recoveryHint = API_URL.startsWith('https://')
      ? 'Check that the Render service is running and this build uses the correct EXPO_PUBLIC_API_URL.'
      : 'On a phone using local development, connect to the same Wi-Fi and run Django with "python manage.py runserver 0.0.0.0:8000".';
    throw new Error(
      `Can't reach the Klink! API at ${API_URL}. ${error instanceof Error ? error.message : ''} ${recoveryHint}`,
    );
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.detail || Object.values(data).flat().join(' ');
    throw new Error(typeof detail === 'string' ? detail : 'The request could not be completed.');
  }
  return data as T;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

const drinks = ['Craft IPA', 'Espresso martini', 'Citrus mocktail', 'Red wine', 'Old fashioned'];
function matchesVenueSearch(venue: { name?: string; title?: string; kind?: string; neighborhood?: string; address?: string; description?: string }, query: string) {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return true;
  const terms = [term, ...(term.endsWith('s') ? [term.slice(0, -1)] : [])];
  return [venue.name, venue.title, venue.kind, venue.neighborhood, venue.address, venue.description]
    .some((value) => terms.some((candidate) => value?.toLocaleLowerCase().includes(candidate)));
}

const visibilityOptions: { key: UserInfo['visibility']; label: string }[] = [
  { key: 'trusted', label: 'Trusted crew' },
  { key: 'friends', label: 'Friends' },
  { key: 'everyone', label: 'Everyone' },
];

type ThemeMode = 'dark' | 'light';
type ThemeColors = {
  background: string;
  surface: string;
  surfaceLight: string;
  border: string;
  text: string;
  muted: string;
  lilac: string;
  coral: string;
  green: string;
  input: string;
  tabSurface: string;
  tabBorder: string;
  accentSurface: string;
  accentBorder: string;
  accentText: string;
  pillText: string;
  noticeSurface: string;
  noticeBorder: string;
  noticeText: string;
  heroSurface: string;
  heroBorder: string;
  locationSurface: string;
  iconSurface: string;
  onAccent: string;
  tabActive: string;
  liveSurface: string;
  subtleSurface: string;
  alertSurface: string;
  alertBorder: string;
  safetySurface: string;
  safetyBorder: string;
  safetyAccent: string;
  safetyMuted: string;
  safetyCopy: string;
  negativeSurface: string;
  negativeBorder: string;
  negativeText: string;
  memberAvatarSurface: string;
  footer: string;
  trustSurface: string;
  trustBorder: string;
  discoveryAvatar: string;
};
const themePalettes: Record<ThemeMode, ThemeColors> = {
  dark: {
    background: '#100E17',
    surface: '#191623',
    surfaceLight: '#211D2D',
    border: '#302A3F',
    text: '#F7F2FF',
    muted: '#A8A0B7',
    lilac: '#C4A7FF',
    coral: '#FF8D79',
    green: '#8EE5BC',
    input: '#110F19',
    tabSurface: 'rgba(35,31,47,0.96)',
    tabBorder: 'rgba(255,255,255,0.12)',
    accentSurface: '#41335C',
    accentBorder: '#51446A',
    accentText: '#F0E7FF',
    pillText: '#C0B9CB',
    noticeSurface: '#33273D',
    noticeBorder: '#644D72',
    noticeText: '#E8D5FF',
    heroSurface: '#272039',
    heroBorder: '#403258',
    locationSurface: '#191623',
    iconSurface: '#302843',
    onAccent: '#1C1428',
    tabActive: 'rgba(196,167,255,0.16)',
    liveSurface: '#263F36',
    subtleSurface: '#242A26',
    alertSurface: '#332327',
    alertBorder: '#59363C',
    safetySurface: '#302025',
    safetyBorder: '#60353C',
    safetyAccent: '#FFA99B',
    safetyMuted: '#F1DADD',
    safetyCopy: '#CFB8B8',
    negativeSurface: '#3B292E',
    negativeBorder: '#68434D',
    negativeText: '#B74646',
    memberAvatarSurface: '#41335C',
    footer: '#827A8D',
    trustSurface: '#24352C',
    trustBorder: '#456650',
    discoveryAvatar: '#D5B6FF',
  },
  light: {
    background: '#F7F4FC',
    surface: '#FFFFFF',
    surfaceLight: '#F0EAF8',
    border: '#DDD4E9',
    text: '#241C30',
    muted: '#6E647B',
    lilac: '#7042B8',
    coral: '#B74631',
    green: '#26734D',
    input: '#FFFFFF',
    tabSurface: 'rgba(255,255,255,0.97)',
    tabBorder: 'rgba(36,28,48,0.12)',
    accentSurface: '#E8DDF8',
    accentBorder: '#C3ACE3',
    accentText: '#392252',
    pillText: '#5D536A',
    noticeSurface: '#F1E8FA',
    noticeBorder: '#D5C2E8',
    noticeText: '#49335F',
    heroSurface: '#EFE8F7',
    heroBorder: '#D9CBEA',
    locationSurface: '#F5F0FA',
    iconSurface: '#E8DDF8',
    onAccent: '#FFFFFF',
    tabActive: 'rgba(112,66,184,0.12)',
    liveSurface: '#E1F2E8',
    subtleSurface: '#F0F5F0',
    alertSurface: '#F9ECEE',
    alertBorder: '#E9C9CF',
    safetySurface: '#FCEDEF',
    safetyBorder: '#E8C4CB',
    safetyAccent: '#9E392E',
    safetyMuted: '#6A3A43',
    safetyCopy: '#71545A',
    negativeSurface: '#F8E8E8',
    negativeBorder: '#E8C5C5',
    negativeText: '#9B3535',
    memberAvatarSurface: '#E8DDF8',
    footer: '#766D80',
    trustSurface: '#E5F4EB',
    trustBorder: '#B5D9C1',
    discoveryAvatar: '#7042B8',
  },
};

type ThemeContextValue = {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
};
const ThemeContext = createContext<ThemeContextValue | null>(null);

function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider.');
  return context;
}

function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('dark');
  const didLoadMode = useRef(false);
  useEffect(() => {
    AsyncStorage.getItem('klink-theme').then((storedMode) => {
      if (!didLoadMode.current && (storedMode === 'dark' || storedMode === 'light')) setMode(storedMode);
      didLoadMode.current = true;
    }).catch((error: unknown) => {
      didLoadMode.current = true;
      Alert.alert('Theme preference unavailable', message(error));
    });
  }, []);
  const saveMode = useCallback((nextMode: ThemeMode) => {
    didLoadMode.current = true;
    setMode(nextMode);
    AsyncStorage.setItem('klink-theme', nextMode).catch((error: unknown) => {
      Alert.alert('Could not save theme preference', message(error));
    });
  }, []);
  const colors = themePalettes[mode];
  const styles = useMemo(() => createStyles(colors), [colors]);
  const value = useMemo(() => ({ mode, setMode: saveMode, colors, styles }), [mode, saveMode, colors, styles]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function AppContent() {
  const { mode, setMode, colors, styles } = useTheme();
  const insets = useSafeAreaInsets();
  const [token, setToken] = useState('');
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [establishmentDashboard, setEstablishmentDashboard] = useState<EstablishmentDashboard | null>(null);
  const [isEstablishment, setIsEstablishment] = useState(false);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'verify'>('login');
  const [legalDocument, setLegalDocument] = useState<'terms' | 'privacy' | null>(null);
  const [accountMode, setAccountMode] = useState<'user' | 'establishment' | 'organizer'>('user');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [establishmentPage, setEstablishmentPage] = useState<'overview' | 'profile' | 'listings' | 'events'>('overview');
  const [androidMenuOpen, setAndroidMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('+254');
  const [birthDate, setBirthDate] = useState('');
  const [code, setCode] = useState('');
  const [verifyChannel, setVerifyChannel] = useState<'email' | 'phone'>('email');
  const [newFriend, setNewFriend] = useState('');
  const [section, setSection] = useState<MainSection>('Tonight');
  const [cards, setCards] = useState<DiscoveryCard[]>([]);
  const [matches, setMatches] = useState<DiscoveryMatchInfo[]>([]);
  const [memberProfile, setMemberProfile] = useState<MemberProfileInfo | null>(null);
  const [profilePhotos, setProfilePhotos] = useState<UserPhoto[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversation, setActiveConversation] = useState<ConversationSummary | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [storyItems, setStoryItems] = useState<OutingPhoto[]>([]);
  const [storyOwner, setStoryOwner] = useState('');
  const [storyIndex, setStoryIndex] = useState(0);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupMembers, setGroupMembers] = useState<number[]>([]);
  const [heatmap, setHeatmap] = useState<HeatmapData>({ heat: [], venues: [], map_events: [], privacy_threshold: 3 });
  const [mapFullscreenOpen, setMapFullscreenOpen] = useState(false);
  const [mapFullscreenSource, setMapFullscreenSource] = useState<'Tonight' | 'Map'>('Map');
  const [mapPlaceFocus, setMapPlaceFocus] = useState<MapLocation | null>(null);
  const [events, setEvents] = useState<EventInfo[]>([]);
  const [favoritesData, setFavoritesData] = useState<FavoritesData>({ items: [], upcoming_events: [] });
  const [calendarEvents, setCalendarEvents] = useState<EventInfo[]>([]);
  const [favoriteResults, setFavoriteResults] = useState<FavoriteItem[]>([]);
  const [favoriteSearch, setFavoriteSearch] = useState('');
  const [businessEmail, setBusinessEmail] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [businessType, setBusinessType] = useState('bar');
  const [businessPhone, setBusinessPhone] = useState('+254');
  const [businessWebsite, setBusinessWebsite] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueKind, setVenueKind] = useState('bar');
  const [venueNeighborhood, setVenueNeighborhood] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  const [venueLatitude, setVenueLatitude] = useState('');
  const [venueLongitude, setVenueLongitude] = useState('');
  const [venueDescription, setVenueDescription] = useState('');
  const [usePhotoOnDiscover, setUsePhotoOnDiscover] = useState(false);
  const [discoveryPhotoIndex, setDiscoveryPhotoIndex] = useState(0);
  const [drinkInput, setDrinkInput] = useState('');
  const [tonightSearch, setTonightSearch] = useState('');
  const [mapSearch, setMapSearch] = useState('');
  const [profileFirstName, setProfileFirstName] = useState('');
  const [profileLastName, setProfileLastName] = useState('');
  const [profileBio, setProfileBio] = useState('');
  const [profilePreferences, setProfilePreferences] = useState('');
  const [profilePhotoUrl, setProfilePhotoUrl] = useState('');
  const [businessLogoUrl, setBusinessLogoUrl] = useState('');
  const [businessSocialLinks, setBusinessSocialLinks] = useState<Record<string, string>>({});
  const [artistBio, setArtistBio] = useState('');
  const [artistGenres, setArtistGenres] = useState('');
  const [venueOpeningHours, setVenueOpeningHours] = useState('');
  const [venueReservationUrl, setVenueReservationUrl] = useState('');
  const [venueAmenities, setVenueAmenities] = useState('');
  const [venueImageUrl, setVenueImageUrl] = useState('');
  const [venueMediaUrls, setVenueMediaUrls] = useState<string[]>([]);
  const [venueLocation, setVenueLocation] = useState<MapLocation | null>(null);
  const [eventTitle, setEventTitle] = useState('');
  const [eventDescription, setEventDescription] = useState('');
  const [eventVenueId, setEventVenueId] = useState('');
  const [eventStartsAt, setEventStartsAt] = useState('');
  const [eventEndsAt, setEventEndsAt] = useState('');
  const [eventPosterUrl, setEventPosterUrl] = useState('');
  const [eventTicketUrl, setEventTicketUrl] = useState('');
  const [eventLocation, setEventLocation] = useState<MapLocation | null>(null);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [editingEventOriginal, setEditingEventOriginal] = useState<EventInfo | null>(null);
  const [selectedFavorite, setSelectedFavorite] = useState<FavoriteItem | null>(null);

  async function loadFavorites(activeToken = token) {
    setFavoritesData(await api<FavoritesData>('/favorites/', activeToken));
  }

  async function loadConversations(activeToken = token) {
    setConversations(await api<ConversationSummary[]>('/conversations/', activeToken));
  }

  async function loadCalendar(activeToken = token) {
    setCalendarEvents(await api<EventInfo[]>('/event-calendar/', activeToken));
  }

  const refresh = useCallback(async (activeToken = token) => {
    const data = await api<Dashboard>('/dashboard/', activeToken);
    setDashboard(data);
    const [crew, favorites, chatList, calendar] = await Promise.all([
      api<Friend[]>('/friends/', activeToken),
      api<FavoritesData>('/favorites/', activeToken),
      api<ConversationSummary[]>('/conversations/', activeToken),
      api<EventInfo[]>('/event-calendar/', activeToken),
    ]);
    setFriends(crew);
    setFavoritesData(favorites);
    setConversations(chatList);
    setCalendarEvents(calendar);
  }, [token]);

  const refreshEstablishment = useCallback(async (activeToken = token) => {
    const data = await api<EstablishmentDashboard>('/establishment/dashboard/', activeToken);
    setEstablishmentDashboard(data);
    setBusinessName(data.business_name);
    setBusinessPhone(data.contact_phone || '+254');
    setBusinessWebsite(data.website);
    setBusinessLogoUrl(data.logo_url || '');
    setBusinessSocialLinks(data.social_links || {});
    setArtistBio(data.artist_bio || '');
    setArtistGenres((data.genres || []).join(', '));
  }, [token]);

  async function loadDiscovery() {
    const result = await api<DiscoveryCard[]>('/discovery/cards/', token);
    setCards(result);
    const foundMatches = await api<DiscoveryMatchInfo[]>('/discovery/matches/', token);
    setMatches(foundMatches);
  }

  async function loadHeatmap() {
    setHeatmap(await api<HeatmapData>('/heatmap/', token));
  }

  useEffect(() => {
    if (!token || isEstablishment || (section !== 'Tonight' && section !== 'Map')) return;
    const query = section === 'Map' ? mapSearch : tonightSearch;
    const timer = setTimeout(() => {
      api<EventInfo[]>(`/events/${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`, token)
        .then(setEvents)
        .catch((error) => setNotice(message(error)));
    }, 350);
    return () => clearTimeout(timer);
  }, [token, isEstablishment, section, mapSearch, tonightSearch]);

  useEffect(() => {
    if (!token || isEstablishment || section !== 'Favorites') return;
    const query = favoriteSearch.trim();
    if (query.length < 2) {
      setFavoriteResults([]);
      return;
    }
    const timer = setTimeout(() => {
      api<FavoriteItem[]>(`/favorites/search/?q=${encodeURIComponent(query)}`, token)
        .then(setFavoriteResults)
        .catch((error) => setNotice(message(error)));
    }, 300);
    return () => clearTimeout(timer);
  }, [token, isEstablishment, section, favoriteSearch]);

  function openSection(next: MainSection) {
    setSection(next);
    if (next === 'Favorites') {
      setSelectedFavorite(null);
      loadFavorites().catch((error) => setNotice(message(error)));
      loadHeatmap().catch((error) => setNotice(message(error)));
    }
    if (next === 'Calendar') {
      loadCalendar().catch((error) => setNotice(message(error)));
    }
    if (next === 'Discover' && dashboard?.user.open_to_meet) {
      loadDiscovery().catch((error) => setNotice(message(error)));
    }
    if (next === 'Map' || next === 'Tonight') {
      loadHeatmap().catch((error) => setNotice(message(error)));
    }
    if (next === 'Profile' && dashboard) {
      setProfileFirstName(dashboard.user.first_name);
      setProfileLastName(dashboard.user.last_name);
      setProfileBio(dashboard.user.bio);
      setProfilePreferences(dashboard.user.preferences.join(', '));
      setProfilePhotoUrl(dashboard.user.profile_photo_url);
      api<UserPhoto[]>('/photos/', token).then(setProfilePhotos).catch((error) => setNotice(message(error)));
    }
    if (next === 'Chat') {
      setActiveConversation(null);
      setChatMessages([]);
      loadConversations().catch((error) => setNotice(message(error)));
    }
  }

  function openFavorite(item: FavoriteItem) {
    setSelectedFavorite(item);
    setSection('FavoriteDetail');
    loadHeatmap().catch((error) => setNotice(message(error)));
  }

  function openStories(owner: string, stories: OutingPhoto[]) {
    const activeStories = stories.filter((story) =>
      new Date(story.created_at).getTime() >= Date.now() - 24 * 60 * 60 * 1000);
    if (!activeStories.length) return;
    setStoryOwner(owner);
    setStoryItems(activeStories);
    setStoryIndex(0);
  }

  async function toggleStoryDiscover(photo: OutingPhoto, useForDiscover: boolean) {
    await run(async () => {
      const updated = await api<OutingPhoto>('/night-out-photos/', token, 'PATCH', {
        photo_id: photo.id,
        use_for_discover: useForDiscover,
      });
      setStoryItems((current) => current.map((item) => item.id === updated.id ? updated : item));
      await refresh();
      if (dashboard?.user.open_to_meet) await loadDiscovery();
      setNotice(useForDiscover ? 'This story is now included in your Discover photos.' : 'This story was removed from your Discover photos.');
    });
  }

  async function toggleEventCalendar(event: EventInfo) {
    await run(async () => {
      const isMarked = calendarEvents.some((item) => item.id === event.id);
      if (isMarked) {
        await api(`/event-calendar/?event_id=${event.id}`, token, 'DELETE');
      } else {
        await api('/event-calendar/', token, 'POST', { event_id: event.id });
      }
      await loadCalendar();
    });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function login() {
    await run(async () => {
      const session = await api<AuthResponse>('/auth/login/', undefined, 'POST', { username, password });
      setToken(session.token);
      setIsEstablishment(false);
      await refresh(session.token);
    });
  }

  async function establishmentLogin() {
    await run(async () => {
      const session = await api<{ token: string }>('/establishment/auth/login/', undefined, 'POST', {
        email: businessEmail,
        password,
      });
      setToken(session.token);
      setIsEstablishment(true);
      await refreshEstablishment(session.token);
    });
  }

  async function establishmentRegister() {
    await run(async () => {
      const session = await api<{ token: string; verification_status: string }>('/establishment/auth/register/', undefined, 'POST', {
        email: businessEmail,
        business_name: businessName,
        establishment_type: businessType,
        contact_phone: businessPhone.replace(/[\s()-]/g, ''),
        website: businessWebsite,
        password,
        terms_accepted: termsAccepted,
        privacy_acknowledged: privacyAccepted,
      });
      setToken(session.token);
      setIsEstablishment(true);
      await refreshEstablishment(session.token);
      setNotice('Account created. Your venue account is pending administrator verification.');
    });
  }

  async function register() {
    await run(async () => {
      const result = await api<{ message: string }>('/auth/register/', undefined, 'POST', {
        username,
        email,
        phone: phone.replace(/[\s()-]/g, ''),
        date_of_birth: birthDate,
        password,
        terms_accepted: termsAccepted,
        privacy_acknowledged: privacyAccepted,
      });
      setAuthMode('verify');
      setNotice(result.message);
    });
  }

  async function verify() {
    await run(async () => {
      const result = await api<{ fully_verified: boolean }>('/auth/verify/', undefined, 'POST', {
        username,
        channel: verifyChannel,
        code,
      });
      if (result.fully_verified) {
        setAuthMode('login');
        setNotice('Email and phone verified. Sign in to continue.');
      } else {
        setNotice('One channel verified. Verify the other channel to sign in.');
      }
    });
  }

  async function resendVerificationEmail() {
    await run(async () => {
      await api(
        '/auth/resend-verification-email/',
        undefined,
        'POST',
        { email },
      );
      setNotice('If that account can receive a new verification email, a code has been sent.');
    });
  }

  async function updateSettings(update: Partial<UserInfo>) {
    if (!dashboard) return;
    await run(async () => {
      await api('/settings/', token, 'PATCH', {
        visibility: update.visibility ?? dashboard.user.visibility,
        pin_duration_hours: update.pin_duration_hours ?? dashboard.user.pin_duration_hours,
        share_location: update.share_location ?? dashboard.user.share_location,
      });
      await refresh();
    });
  }

  async function updateDrink(drink: string) {
    await run(async () => {
      await api('/status/', token, 'PATCH', { current_drink: drink });
      await refresh();
      setDrinkInput('');
    });
  }

  async function saveProfile() {
    await run(async () => {
      const preferences = profilePreferences.split(',').map((item) => item.trim()).filter(Boolean);
      await api('/profile/', token, 'PATCH', {
        first_name: profileFirstName,
        last_name: profileLastName,
        bio: profileBio,
        preferences,
        profile_photo_url: profilePhotoUrl,
      });
      await refresh();
      setNotice('Your profile has been updated.');
    });
  }

  async function uploadImage(
    kind: 'profile' | 'user_photo' | 'establishment' | 'venue' | 'gallery' | 'event' | 'night_out',
    source: 'camera' | 'library' = 'library',
  ) {
    const permission = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      throw new Error(source === 'camera'
        ? 'Allow camera access to take a Night Out photo.'
        : 'Allow photo library access to choose an image.');
    }
    const selection = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: true, quality: 0.85 })
      : await ImagePicker.launchImageLibraryAsync({
      mediaTypes: kind === 'gallery' ? ['images', 'videos'] : ['images'],
      allowsEditing: kind !== 'gallery',
      quality: 0.85,
    });
    if (selection.canceled) return null;
    const asset = selection.assets[0];
    const activeOuting = kind === 'night_out'
      ? dashboard?.outings.find((outing) =>
        outing.is_member && outing.is_active && new Date(outing.ends_at).getTime() > Date.now())
      : undefined;
    const fileName = asset.fileName || (asset.type === 'video' ? 'klink-upload.mp4' : 'klink-upload.jpg');
    const signed = await api<{
      cloud_name: string;
      api_key: string;
      folder: string;
      public_id: string;
      timestamp: number;
      signature: string;
      resource_type: string;
    }>('/media/signature/', token, 'POST', {
      kind,
      resource_type: kind === 'gallery' && asset.type === 'video' ? 'video' : 'image',
      ...(activeOuting ? { outing_id: activeOuting.id } : {}),
    });
    const uploadUrl = `https://api.cloudinary.com/v1_1/${signed.cloud_name}/${signed.resource_type}/upload`;
    const uploadParameters = {
      api_key: signed.api_key,
      folder: signed.folder,
      public_id: signed.public_id,
      timestamp: String(signed.timestamp),
      signature: signed.signature,
    };
    let result: { secure_url?: string; error?: { message?: string } };
    if (Platform.OS === 'web') {
      const fileResponse = await fetch(asset.uri);
      if (!fileResponse.ok) throw new Error('The selected media could not be read.');
      const formData = new FormData();
      formData.append('file', await fileResponse.blob(), fileName);
      Object.entries(uploadParameters).forEach(([name, value]) => formData.append(name, value));
      const response = await fetch(uploadUrl, { method: 'POST', body: formData });
      result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error?.message || 'Cloudinary could not upload this image.');
      }
    } else {
      const response = await new ExpoFile(asset.uri).upload(uploadUrl, {
        uploadType: UploadType.MULTIPART,
        fieldName: 'file',
        mimeType: asset.mimeType || (asset.type === 'video' ? 'video/mp4' : 'image/jpeg'),
        parameters: uploadParameters,
      });
      try {
        result = JSON.parse(response.body);
      } catch {
        throw new Error('Cloudinary returned an invalid upload response.');
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(result.error?.message || 'Cloudinary could not upload this image.');
      }
    }
    if (typeof result.secure_url !== 'string') {
      throw new Error(result.error?.message || 'Cloudinary could not upload this image.');
    }
    return result.secure_url;
  }

  async function chooseImage(
    kind: 'profile' | 'user_photo' | 'establishment' | 'venue' | 'gallery' | 'event' | 'night_out',
    source: 'camera' | 'library' = 'library',
  ) {
    await run(async () => {
      const activeOuting = dashboard?.outings.find((outing) =>
        outing.is_member && outing.is_active && new Date(outing.ends_at).getTime() > Date.now());
      const url = await uploadImage(kind, source);
      if (!url) return;
      if (kind === 'profile') {
        setProfilePhotoUrl(url);
      } else if (kind === 'user_photo') {
        const photo = await api<UserPhoto>('/photos/', token, 'POST', { image_url: url });
        setProfilePhotos((current) => [photo, ...current]);
      } else if (kind === 'night_out' && activeOuting) {
        await api<OutingPhoto>('/night-out-photos/', token, 'POST', {
          image_url: url,
          outing_id: activeOuting.id,
          use_for_discover: usePhotoOnDiscover,
        });
        await refresh();
        if (dashboard?.user.open_to_meet) await loadDiscovery();
        setNotice('Your story photo is live for 24 hours.');
      } else if (kind === 'night_out') {
        await api<OutingPhoto>('/night-out-photos/', token, 'POST', {
          image_url: url,
          use_for_discover: usePhotoOnDiscover,
        });
        await refresh();
        setNotice('Your story photo is live for 24 hours and visible to your crew.');
      } else if (kind === 'establishment') {
        await api('/establishment/profile/', token, 'PATCH', { logo_url: url });
        setBusinessLogoUrl(url);
      } else if (kind === 'gallery') {
        setVenueMediaUrls((current) => [...current, url]);
      } else if (kind === 'event') {
        setEventPosterUrl(url);
      } else {
        setVenueImageUrl(url);
      }
      if (kind !== 'night_out') setNotice('Image uploaded to Cloudinary.');
    });
  }

  async function updateDiscoverySettings(update: { open_to_meet?: boolean; radius_km?: number; bio?: string }) {
    await run(async () => {
      const openToMeet = update.open_to_meet ?? dashboard?.user.open_to_meet ?? false;
      if (openToMeet && !dashboard?.user.open_to_meet) {
        const coordinates = await currentPosition();
        await api('/location/', token, 'POST', coordinates);
      }
      await api('/discovery/settings/', token, 'PATCH', {
        open_to_meet: openToMeet,
        radius_km: update.radius_km ?? dashboard?.user.discovery_radius_km ?? 10,
        bio: update.bio ?? dashboard?.user.bio ?? '',
      });
      await refresh();
      if (openToMeet) {
        const result = await api<DiscoveryCard[]>('/discovery/cards/', token);
        setCards(result);
        setMatches(await api<DiscoveryMatchInfo[]>('/discovery/matches/', token));
      } else {
        setCards([]);
      }
      setNotice(openToMeet ? 'Nearby discovery is on. Your exact location is never shown to discovery cards.' : 'Nearby discovery is paused.');
    });
  }

  async function swipe(card: DiscoveryCard, direction: 'like' | 'pass') {
    await run(async () => {
      setDiscoveryPhotoIndex(0);
      const result = await api<{ matched: boolean; username: string | null }>(
        '/discovery/cards/',
        token,
        'POST',
        { user_id: card.user_id, direction },
      );
      if (result.matched && result.username) setNotice(`It's a match with ${result.username}!`);
      await loadDiscovery();
    });
  }

  async function blockDiscoveryUser(card: DiscoveryCard) {
    await run(async () => {
      await api('/discovery/blocks/', token, 'POST', { user_id: card.user_id });
      await loadDiscovery();
      setNotice(`${card.username} was blocked.`);
    });
  }

  async function openMemberProfile(userId: number) {
    setMemberProfile(null);
    setSection('Member');
    await run(async () => {
      setMemberProfile(await api<MemberProfileInfo>(`/members/${userId}/`, token));
    });
  }

  async function startDirectChat(userId: number) {
    await run(async () => {
      const conversation = await api<ConversationSummary>('/conversations/', token, 'POST', {
        chat_type: 'direct',
        user_id: userId,
      });
      setActiveConversation(conversation);
      setChatMessages([]);
      setSection('Chat');
      await loadConversations();
    });
  }

  async function openConversation(conversation: ConversationSummary) {
    setActiveConversation(conversation);
    setSection('Chat');
    await run(async () => {
      setChatMessages(await api<ChatMessage[]>(`/conversations/${conversation.id}/messages/`, token));
      await loadConversations();
    });
  }

  async function sendChatMessage() {
    const body = chatDraft.trim();
    if (!activeConversation || !body) return;
    await run(async () => {
      const sent = await api<ChatMessage>(
        `/conversations/${activeConversation.id}/messages/`,
        token,
        'POST',
        { body },
      );
      setChatMessages((current) => [...current, sent]);
      setChatDraft('');
      await loadConversations();
    });
  }

  async function createGroupChat() {
    await run(async () => {
      const conversation = await api<ConversationSummary>('/conversations/', token, 'POST', {
        chat_type: 'group',
        title: groupTitle,
        participant_ids: groupMembers,
      });
      setGroupTitle('');
      setGroupMembers([]);
      setActiveConversation(conversation);
      setChatMessages([]);
      await loadConversations();
    });
  }

  async function currentPosition() {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') throw new Error('Allow location access to share your pin.');
    const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { latitude: position.coords.latitude, longitude: position.coords.longitude };
  }

  async function shareLocation(venue?: Venue) {
    await run(async () => {
      const coordinates = await currentPosition();
      await api('/location/', token, 'POST', {
        ...coordinates,
        ...(venue ? { venue_id: venue.id } : {}),
      });
      await refresh();
      setNotice(venue ? `Checked in at ${venue.name}. Your pin expires automatically.` : 'Your crew can see your pin until it expires.');
    });
  }

  async function stopSharing() {
    await run(async () => {
      await api('/location/', token, 'DELETE');
      await refresh();
      setNotice('Your location pin is hidden.');
    });
  }

  async function tapOut() {
    await run(async () => {
      let coordinates: { latitude: number; longitude: number } | undefined;
      try {
        coordinates = await currentPosition();
      } catch {
        coordinates = undefined;
      }
      const result = await api<{ trusted_contacts: string[]; location_shared: boolean }>(
        '/safety/',
        token,
        'POST',
        { action: 'tap_out', ...coordinates },
      );
      setNotice(
        `Tap Out sent to ${result.trusted_contacts.join(', ')}${result.location_shared ? ' with your exact location' : '. Location access was unavailable'}. This does not contact emergency services.`,
      );
    });
  }

  async function homeSafe() {
    await run(async () => {
      await api('/safety/', token, 'POST', { action: 'home_safe' });
      setNotice('Home-safe check-in recorded.');
    });
  }

  async function addFriend() {
    const name = newFriend.trim();
    if (!name) return;
    await run(async () => {
      await api('/friends/', token, 'POST', { username: name, trusted: true });
      setNewFriend('');
      await refresh();
      setNotice(`${name} added to your Trusted Crew.`);
    });
  }

  async function toggleTrusted(friend: Friend) {
    await run(async () => {
      await api('/friends/', token, 'PATCH', { username: friend.username, trusted: !friend.trusted });
      await refresh();
    });
  }

  async function toggleFavorite(kind: FavoriteItem['kind'], id: number, isFavorited: boolean) {
    await run(async () => {
      if (isFavorited) {
        await api(`/favorites/?kind=${encodeURIComponent(kind)}&id=${id}`, token, 'DELETE');
      } else {
        await api('/favorites/', token, 'POST', { kind, id });
      }
      await loadFavorites();
      setFavoriteResults((current) => current.map((item) =>
        item.kind === kind && item.id === id ? { ...item, is_favorited: !isFavorited } : item));
      setSelectedFavorite((current) => current?.kind === kind && current.id === id
        ? { ...current, is_favorited: !isFavorited }
        : current);
    });
  }

  function isFavorite(kind: FavoriteItem['kind'], id: number) {
    return favoritesData.items.some((item) => item.kind === kind && item.id === id);
  }

  async function openSocialLink(url: string) {
    await run(async () => {
      if (!/^https?:\/\//i.test(url)) throw new Error('This social link is not a valid web URL.');
      await Linking.openURL(url);
    });
  }

  async function createOuting() {
    if (activeOuting) {
      setNotice(`Your Night Out is already active${activeOuting.title ? `: ${activeOuting.title}` : ''}.`);
      return;
    }
    await run(async () => {
      const venue = dashboard?.venues[0];
      await api('/outings/', token, 'POST', {
        title: 'Tonight with the crew',
        ...(venue ? { venue: venue.id } : {}),
      });
      await refresh();
      setNotice('Your Night Out is live for 8 hours.');
    });
  }

  async function joinOuting(outing: Outing) {
    await run(async () => {
      await api(`/outings/${outing.id}/join/`, token, 'POST', {});
      await refresh();
      setNotice(`You joined ${outing.title}.`);
    });
  }

  async function endOuting(outing: Outing) {
    await run(async () => {
      await api(`/outings/${outing.id}/`, token, 'DELETE');
      await refresh();
      setStoryItems([]);
      setNotice(`Night Out ended. Its temporary photos are no longer available.`);
    });
  }

  async function sendCheers(friend: Friend) {
    await run(async () => {
      const result = await api<{ message: string }>('/cheers/', token, 'POST', { username: friend.username });
      setNotice(result.message);
    });
  }

  async function claimOffer(venue: Venue) {
    await run(async () => {
      const result = await api<{ code: string; offer: string; expires_at: string }>(
        `/venues/${venue.id}/claim/`,
        token,
        'POST',
        {},
      );
      Alert.alert('Partner offer', `${result.offer}\n\nYour one-time code: ${result.code}\n\nExpires in 30 minutes.`);
    });
  }

  function clearEventForm() {
    setEditingEventId(null);
    setEditingEventOriginal(null);
    setEventTitle('');
    setEventDescription('');
    setEventVenueId('');
    setEventStartsAt('');
    setEventEndsAt('');
    setEventPosterUrl('');
    setEventTicketUrl('');
    setEventLocation(null);
  }

  function editBusinessEvent(event: EventInfo) {
    setEditingEventId(event.id);
    setEditingEventOriginal(event);
    setEventTitle(event.title);
    setEventDescription(event.description);
    setEventVenueId(String(event.venue));
    setEventStartsAt(toLocalDateTimeInput(event.starts_at));
    setEventEndsAt(toLocalDateTimeInput(event.ends_at));
    setEventPosterUrl(event.poster_url);
    setEventTicketUrl(event.ticket_url);
    setEventLocation(
      event.latitude !== null && event.longitude !== null
        ? { latitude: event.latitude, longitude: event.longitude }
        : null,
    );
    setEstablishmentPage('events');
  }

  async function createBusinessEvent() {
    await run(async () => {
      const start = new Date(eventStartsAt);
      const end = new Date(eventEndsAt);
      if (!eventTitle.trim() || !eventVenueId || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new Error('Add an event name, venue, start time, and end time.');
      }
      if (!eventPosterUrl || !eventTicketUrl.trim()) {
        throw new Error('Upload an event poster and add a ticket purchase link.');
      }
      if (!eventLocation) {
        throw new Error('Tap the map to pin the event location.');
      }
      const eventData: Record<string, string | number> = {
        title: eventTitle.trim(),
        description: eventDescription.trim(),
        venue: Number(eventVenueId),
        latitude: eventLocation.latitude,
        longitude: eventLocation.longitude,
        poster_url: eventPosterUrl,
        ticket_url: eventTicketUrl.trim(),
      };
      if (editingEventId === null) {
        await api('/establishment/events/', token, 'POST', {
          ...eventData,
          starts_at: start.toISOString(),
          ends_at: end.toISOString(),
        });
      } else {
        if (!editingEventOriginal) throw new Error('Select an event to edit again.');
        if (eventStartsAt !== toLocalDateTimeInput(editingEventOriginal.starts_at)) {
          eventData.starts_at = start.toISOString();
        }
        if (eventEndsAt !== toLocalDateTimeInput(editingEventOriginal.ends_at)) {
          eventData.ends_at = end.toISOString();
        }
        await api(`/establishment/events/${editingEventId}/`, token, 'PATCH', eventData);
      }
      const wasEditing = editingEventId !== null;
      clearEventForm();
      await refreshEstablishment();
      setNotice(wasEditing
        ? 'Event updated and submitted for superadmin approval.'
        : 'Event submitted for superadmin approval. It will be searchable once approved.');
    });
  }

  async function trackEvent(eventId: number, action: 'view' | 'ticket_click') {
    return api<{ ticket_url?: string; tracked?: boolean }>(
      `/events/${eventId}/engagement/`,
      token,
      'POST',
      { action },
    );
  }

  async function openEventDetails(event: EventInfo) {
    await run(async () => {
      await trackEvent(event.id, 'view');
      Alert.alert(
        event.title,
        `${event.description ? `${event.description}\n\n` : ''}${event.venue_name} · ${event.neighborhood}\n${new Date(event.starts_at).toLocaleString()}\nBy ${event.organizer_name}`,
        [{ text: 'Close' }],
      );
    });
  }

  async function openEventTickets(eventId: number) {
    await run(async () => {
      const result = await trackEvent(eventId, 'ticket_click');
      if (!result.ticket_url || !/^https?:\/\//i.test(result.ticket_url)) {
        throw new Error('This event does not have a valid ticket purchase link.');
      }
      await Linking.openURL(result.ticket_url);
    });
  }

  async function createBusinessVenue() {
    await run(async () => {
      const latitude = venueLatitude.trim() ? Number(venueLatitude) : null;
      const longitude = venueLongitude.trim() ? Number(venueLongitude) : null;
      await api('/establishment/venues/', token, 'POST', {
        name: venueName,
        kind: venueKind,
        neighborhood: venueNeighborhood,
        address: venueAddress,
        description: venueDescription,
        opening_hours: venueOpeningHours,
        reservation_url: venueReservationUrl,
        amenities: venueAmenities.split(',').map((amenity) => amenity.trim()).filter(Boolean),
        image_url: venueImageUrl,
        media_urls: venueMediaUrls,
        latitude,
        longitude,
        is_featured: false,
        is_active: true,
      });
      setVenueName('');
      setVenueAddress('');
      setVenueDescription('');
      setVenueOpeningHours('');
      setVenueReservationUrl('');
      setVenueAmenities('');
      setVenueImageUrl('');
      setVenueMediaUrls([]);
      setVenueLocation(null);
      await refreshEstablishment();
      setNotice('Your venue listing has been added.');
    });
  }

  async function updateBusinessVenue(venueId: number, patch: object) {
    await run(async () => {
      await api('/establishment/venues/', token, 'PATCH', { venue_id: venueId, ...patch });
      await refreshEstablishment();
    });
  }

  async function saveBusinessProfile() {
    await run(async () => {
      await api('/establishment/profile/', token, 'PATCH', {
        business_name: businessName,
        contact_phone: businessPhone.replace(/[\s()-]/g, ''),
        website: businessWebsite,
        logo_url: businessLogoUrl,
        social_links: businessSocialLinks,
        ...(establishmentDashboard?.establishment_type === 'artist' ? {
          artist_bio: artistBio,
          genres: artistGenres.split(',').map((genre) => genre.trim()).filter(Boolean),
        } : {}),
      });
      await refreshEstablishment();
      setNotice('Your profile has been updated.');
    });
  }

  async function acknowledge(alertId: number) {
    await run(async () => {
      await api('/safety/', token, 'POST', { alert_id: alertId });
      await refresh();
      setNotice('Safety alert acknowledged.');
    });
  }

  async function logout() {
    try {
      await api('/auth/logout/', token, 'POST', {});
    } catch (error) {
      setNotice(message(error));
    }
    setToken('');
    setDashboard(null);
    setEstablishmentDashboard(null);
    setIsEstablishment(false);
    setCalendarEvents([]);
    setStoryItems([]);
  }

  useEffect(() => {
    if (!token) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let realtimeConnected = false;
    async function connectRealtime() {
      try {
        const ticket = await api<{ ticket: string }>('/realtime/ticket/', token, 'POST', {});
        if (disposed) return;
        const socketBase = API_URL.replace(/^http/, 'ws').replace(/\/api\/?$/, '/ws/updates/');
        socket = new WebSocket(`${socketBase}?ticket=${encodeURIComponent(ticket.ticket)}`);
        socket.onopen = () => { realtimeConnected = true; };
        socket.onclose = () => { realtimeConnected = false; };
        socket.onerror = () => { realtimeConnected = false; };
        socket.onmessage = (event) => {
          try {
            const update = JSON.parse(event.data) as { event?: string; data?: { username?: string } };
            if (update.event === 'discovery_match' && update.data?.username) {
              setNotice(`It's a match with ${update.data.username}!`);
              api<DiscoveryMatchInfo[]>('/discovery/matches/', token).then(setMatches).catch((error) => setNotice(message(error)));
            }
            if (isEstablishment) {
              refreshEstablishment().catch((error) => setNotice(message(error)));
            } else {
              refresh().catch((error) => setNotice(message(error)));
            }
          } catch (error) {
            setNotice(message(error));
          }
        };
      } catch {
        realtimeConnected = false;
      }
    }
    void connectRealtime();
    const interval = setInterval(() => {
      if (realtimeConnected) return;
      const refreshData = isEstablishment ? refreshEstablishment() : refresh();
      refreshData.catch((error) => setNotice(message(error)));
    }, 15000);
    return () => {
      disposed = true;
      socket?.close();
      clearInterval(interval);
    };
  }, [token, isEstablishment, refresh, refreshEstablishment]);

  if ((!dashboard && !establishmentDashboard) || !token) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
        <KeyboardAvoidingView style={styles.authWrap} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView
            contentContainerStyle={styles.authContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          >
            <View style={styles.brandLockup}>
              <View>
                <Text style={styles.eyebrow}>GOOD NIGHTS, SAFER TOGETHER</Text>
                <Text style={styles.brand}>Klink!</Text>
              </View>
            </View>
            <View style={styles.themeRow}>
              <Text style={styles.settingTitle}>Appearance</Text>
              <View style={styles.themeOptions}>
                {(['light', 'dark'] as const).map((theme) => (
                  <Pressable
                    key={theme}
                    style={[styles.themeOption, mode === theme && styles.themeOptionActive]}
                    onPress={() => setMode(theme)}
                    accessibilityRole="button"
                    accessibilityLabel={`${theme === 'light' ? 'Light' : 'Dark'} appearance`}
                    accessibilityState={{ selected: mode === theme }}
                  >
                    <Text style={[styles.themeOptionText, mode === theme && styles.themeOptionTextActive]}>
                      {theme === 'light' ? '☼ Light' : '☾ Dark'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={styles.authCard}>
              <View style={styles.authTabs}>
                {([
                  { key: 'user', label: 'Fan' },
                  { key: 'establishment', label: 'Venue' },
                  { key: 'organizer', label: 'Artist / organizer' },
                ] as const).map(({ key, label }) => (
                  <Pressable
                    key={key}
                    onPress={() => {
                      setAccountMode(key);
                      if (key === 'establishment' && !['bar', 'club', 'sports'].includes(businessType)) setBusinessType('bar');
                      if (key === 'organizer' && !['event', 'artist', 'concert'].includes(businessType)) setBusinessType('artist');
                      setAuthMode('login');
                      setNotice('');
                    }}
                    style={[styles.authTab, accountMode === key && styles.authTabActive]}
                  >
                    <Text style={[styles.authTabText, accountMode === key && styles.authTabTextActive]}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.authTabs}>
                {(['login', 'register'] as const).map((mode) => (
                  <Pressable key={mode} onPress={() => setAuthMode(mode)} style={[styles.authTab, authMode === mode && styles.authTabActive]}>
                    <Text style={[styles.authTabText, authMode === mode && styles.authTabTextActive]}>
                      {mode === 'login' ? 'Sign in' : 'Create account'}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {accountMode !== 'user' ? (
                <>
                  {authMode === 'register' && (
                    <>
                      <Text style={styles.inputLabel}>{accountMode === 'organizer' ? 'Artist or organizer name' : 'Venue name'}</Text>
                      <TextInput value={businessName} onChangeText={setBusinessName} style={styles.input} placeholder={accountMode === 'organizer' ? 'Your artist or organizer name' : 'Your venue'} placeholderTextColor={colors.muted} />
                      <Text style={styles.inputLabel}>{accountMode === 'organizer' ? 'Artist / organizer type' : 'Venue type'}</Text>
                      <View style={styles.chipWrap}>
                        {(accountMode === 'organizer' ? ['artist', 'event', 'concert'] : ['bar', 'club', 'sports']).map((type) => (
                          <Pill key={type} title={type} active={businessType === type} onPress={() => setBusinessType(type)} />
                        ))}
                      </View>
                      <Text style={styles.inputLabel}>Contact phone (optional)</Text>
                      <TextInput keyboardType="phone-pad" value={businessPhone} onChangeText={setBusinessPhone} style={styles.input} placeholder="+254 712 345 678" placeholderTextColor={colors.muted} />
                      <Text style={styles.inputLabel}>Website (optional)</Text>
                      <TextInput autoCapitalize="none" keyboardType="url" value={businessWebsite} onChangeText={setBusinessWebsite} style={styles.input} placeholder="https://example.com" placeholderTextColor={colors.muted} />
                    </>
                  )}
                  <Text style={styles.inputLabel}>Business email</Text>
                  <TextInput autoCapitalize="none" keyboardType="email-address" value={businessEmail} onChangeText={setBusinessEmail} style={styles.input} placeholder="you@example.com" placeholderTextColor={colors.muted} />
                  <Text style={styles.inputLabel}>Password</Text>
                  <TextInput secureTextEntry value={password} onChangeText={setPassword} style={styles.input} placeholder="At least 12 characters" placeholderTextColor={colors.muted} />
                  {authMode === 'register' && (
                    <>
                      <ConsentCheckbox
                        label="I agree to the Terms of Service"
                        checked={termsAccepted}
                        onPress={() => setTermsAccepted((accepted) => !accepted)}
                      />
                      <Pressable style={styles.legalLinkRow} onPress={() => setLegalDocument('terms')}>
                        <Text style={styles.textLink}>Read Terms of Service</Text>
                      </Pressable>
                      <ConsentCheckbox
                        label="I have read the Data Privacy Notice"
                        checked={privacyAccepted}
                        onPress={() => setPrivacyAccepted((accepted) => !accepted)}
                      />
                      <Pressable style={styles.legalLinkRow} onPress={() => setLegalDocument('privacy')}>
                        <Text style={styles.textLink}>Read Data Privacy Notice</Text>
                      </Pressable>
                      <Text style={styles.helper}>Required · Legal documents version {LEGAL_DOCUMENT_VERSION}</Text>
                    </>
                  )}
                  <PrimaryButton
                    title={authMode === 'register'
                      ? accountMode === 'organizer' ? 'Register artist / organizer' : 'Register venue'
                      : 'Sign in to dashboard'}
                    onPress={authMode === 'register' ? establishmentRegister : establishmentLogin}
                    disabled={busy || (authMode === 'register' && (!termsAccepted || !privacyAccepted))}
                  />
                  <Text style={styles.helper}>Listings are reviewed before publishing. SMS is not required for these accounts.</Text>
                </>
              ) : (
                <>
                  <Text style={styles.inputLabel}>Username</Text>
                  <TextInput autoCapitalize="none" value={username} onChangeText={setUsername} style={styles.input} placeholder="Your username" placeholderTextColor={colors.muted} />
                  {authMode === 'register' && (
                    <>
                      <Text style={styles.inputLabel}>Email</Text>
                      <TextInput autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} style={styles.input} placeholder="you@example.com" placeholderTextColor={colors.muted} />
                      <Text style={styles.inputLabel}>Phone number</Text>
                      <TextInput keyboardType="phone-pad" value={phone} onChangeText={setPhone} style={styles.input} placeholder="+254 712 345 678" placeholderTextColor={colors.muted} />
                      <Text style={styles.inputLabel}>Date of birth (YYYY-MM-DD)</Text>
                      <TextInput value={birthDate} onChangeText={setBirthDate} style={styles.input} placeholder="1995-01-31" placeholderTextColor={colors.muted} />
                    </>
                  )}
                  {authMode !== 'verify' ? (
                    <>
                      <Text style={styles.inputLabel}>Password</Text>
                      <TextInput secureTextEntry value={password} onChangeText={setPassword} style={styles.input} placeholder="At least 8 characters" placeholderTextColor={colors.muted} />
                      {authMode === 'register' && (
                        <>
                          <ConsentCheckbox
                            label="I agree to the Terms of Service"
                            checked={termsAccepted}
                            onPress={() => setTermsAccepted((accepted) => !accepted)}
                          />
                          <Pressable style={styles.legalLinkRow} onPress={() => setLegalDocument('terms')}>
                            <Text style={styles.textLink}>Read Terms of Service</Text>
                          </Pressable>
                          <ConsentCheckbox
                            label="I have read the Data Privacy Notice"
                            checked={privacyAccepted}
                            onPress={() => setPrivacyAccepted((accepted) => !accepted)}
                          />
                          <Pressable style={styles.legalLinkRow} onPress={() => setLegalDocument('privacy')}>
                            <Text style={styles.textLink}>Read Data Privacy Notice</Text>
                          </Pressable>
                          <Text style={styles.helper}>Required · Legal documents version {LEGAL_DOCUMENT_VERSION}. We verify both email and phone before enabling social features.</Text>
                        </>
                      )}
                      <PrimaryButton
                        title={authMode === 'register' ? 'Create account · 18+' : 'Sign in'}
                        onPress={() => (authMode === 'register' ? register() : login())}
                        disabled={busy || (authMode === 'register' && (!termsAccepted || !privacyAccepted))}
                      />
                    </>
                  ) : (
                    <>
                      <Text style={styles.inputLabel}>Verification channel</Text>
                      <View style={styles.chipWrap}>
                        {(['email', 'phone'] as const).map((channel) => (
                          <Pill key={channel} title={channel} active={verifyChannel === channel} onPress={() => setVerifyChannel(channel)} />
                        ))}
                      </View>
                      <Text style={styles.inputLabel}>Six-digit code</Text>
                      <TextInput keyboardType="number-pad" value={code} onChangeText={setCode} style={styles.input} placeholder="000000" placeholderTextColor={colors.muted} />
                      <PrimaryButton title="Verify" onPress={verify} disabled={busy} />
                      <Pressable
                        onPress={resendVerificationEmail}
                        disabled={busy || !email.trim()}
                        style={styles.resendEmailButton}
                      >
                        <Text style={styles.textLink}>Resend verification email</Text>
                      </Pressable>
                    </>
                  )}
                </>
              )}
              {!!notice && <Text style={styles.notice}>{notice}</Text>}
              {busy && <ActivityIndicator color={colors.lilac} style={styles.spinner} />}
            </View>
            <View style={styles.legalLinkRow}>
              <Pressable onPress={() => setLegalDocument('terms')}>
                <Text style={styles.textLink}>Terms of Service</Text>
              </Pressable>
              <Text style={styles.helper}> · </Text>
              <Pressable onPress={() => setLegalDocument('privacy')}>
                <Text style={styles.textLink}>Data Privacy Notice</Text>
              </Pressable>
            </View>
            <Text style={styles.disclaimer}>18+ only · Your location is private by default · Tap Out alerts your crew, not emergency services.</Text>
          </ScrollView>
        </KeyboardAvoidingView>
        <LegalDocumentModal document={legalDocument} onClose={() => setLegalDocument(null)} />
      </SafeAreaView>
    );
  }

  if (isEstablishment && establishmentDashboard) {
    const isArtistAccount = establishmentDashboard.establishment_type === 'artist';
    const isPerformanceOrganizer = ['event', 'concert'].includes(establishmentDashboard.establishment_type);
    const hasPerformanceTools = isArtistAccount || isPerformanceOrganizer;
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
        <KeyboardAvoidingView style={styles.appLayout} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView
          style={styles.screen}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          <View style={styles.header}>
            <View style={styles.headerBrandRow}>
              <View>
                <Text style={styles.eyebrow}>
                  {hasPerformanceTools
                    ? 'ARTIST / ORGANIZER DASHBOARD'
                    : 'VENUE DASHBOARD'}
                </Text>
                <Text style={styles.brand}>{establishmentDashboard.business_name}</Text>
              </View>
            </View>
            <Pressable style={styles.profile} onPress={logout}>
              <Text style={styles.profileText}>OUT</Text>
            </Pressable>
          </View>
          <View style={styles.businessStatus}>
            <Text style={styles.sectionKicker}>ACCOUNT REVIEW</Text>
            <Text style={styles.venueName}>
              {establishmentDashboard.verification_status === 'verified'
                ? `Verified ${['artist', 'event', 'concert'].includes(establishmentDashboard.establishment_type) ? 'artist / organizer' : 'venue'} account`
                : `${['artist', 'event', 'concert'].includes(establishmentDashboard.establishment_type) ? 'Artist / organizer' : 'Venue'} account · ${establishmentDashboard.verification_status}`}
            </Text>
            <Text style={styles.helper}>
              {establishmentDashboard.verification_status === 'verified'
                ? 'Your public profile, venue listings, and approved events are visible according to their status.'
                : 'An administrator reviews accounts before they can publish listings. Sign in here to check status.'}
            </Text>
          </View>
          <View style={styles.metricRow}>
            {hasPerformanceTools ? (
              <>
                <MetricCard title="Fans" value={establishmentDashboard.fan_count} />
                <MetricCard title={isArtistAccount ? 'Performances' : 'Events'} value={establishmentDashboard.events.length} />
                <MetricCard title={isArtistAccount ? 'Active sets' : 'Active events'} value={establishmentDashboard.events.filter((event) =>
                  new Date(event.starts_at).getTime() <= Date.now()
                  && new Date(event.ends_at).getTime() > Date.now()).length} />
              </>
            ) : (
              <>
                <MetricCard title="Live check-ins" value={establishmentDashboard.active_checkins} />
                <MetricCard title="Active offers" value={establishmentDashboard.active_vouchers} />
                <MetricCard title="Venues" value={establishmentDashboard.venues.length} />
                <MetricCard title="Fans" value={establishmentDashboard.fan_count} />
              </>
            )}
          </View>

          <View style={styles.sectionNav}>
            {(['overview', 'events', 'listings', 'profile'] as const).map((page) => (
              <Pressable
                key={page}
                onPress={() => setEstablishmentPage(page)}
                style={[styles.navItem, establishmentPage === page && styles.navItemActive]}
              >
                <Text style={[styles.navText, establishmentPage === page && styles.navTextActive]}>
                  {page === 'overview' ? 'Overview'
                    : page === 'profile' ? (isArtistAccount ? 'Artist profile' : hasPerformanceTools ? 'Organizer profile' : 'Venue profile')
                      : page === 'listings' ? (isArtistAccount ? 'Stages' : 'Venue listings')
                        : isArtistAccount ? 'Performances' : 'Events'}
                </Text>
              </Pressable>
            ))}
          </View>

          {establishmentPage === 'overview' && (
          <>
            <SectionTitle
              title={isArtistAccount ? 'Live performances' : 'Active events'}
              subtitle={isArtistAccount ? 'Performances currently in progress' : 'Events currently in progress'}
            />
            {establishmentDashboard.events
              .filter((event) => new Date(event.starts_at).getTime() <= Date.now() && new Date(event.ends_at).getTime() > Date.now())
              .map((event) => (
                <View key={event.id} style={styles.eventCard}>
                  {event.poster_url ? <Image source={{ uri: event.poster_url }} style={styles.eventPoster} /> : null}
                  <Text style={styles.venueName}>{event.title}</Text>
                  <Text style={styles.venueMeta}>{event.venue_name} · Ends {new Date(event.ends_at).toLocaleString()}</Text>
                  <Text style={[styles.eventApproval, event.approval_status === 'approved' && styles.memberTag]}>
                    {event.approval_status.toUpperCase()}
                  </Text>
                  <Pressable onPress={() => editBusinessEvent(event)} disabled={busy}>
                    <Text style={styles.textLink}>Manage event</Text>
                  </Pressable>
                </View>
              ))}
            {!establishmentDashboard.events.some((event) => new Date(event.starts_at).getTime() <= Date.now() && new Date(event.ends_at).getTime() > Date.now()) && (
              <Text style={styles.helper}>No events are active right now.</Text>
            )}
            <SectionTitle
              title={isArtistAccount ? 'Upcoming performances' : 'Upcoming events'}
              subtitle={isArtistAccount
                ? 'Manage show dates, venue details, posters, and ticket links'
                : 'Manage schedules, event details, and posters'}
            />
            {establishmentDashboard.events
              .filter((event) => new Date(event.starts_at).getTime() > Date.now())
              .slice(0, 3)
              .map((event) => (
                <View key={event.id} style={styles.eventCard}>
                  {event.poster_url ? <Image source={{ uri: event.poster_url }} style={styles.eventPoster} /> : null}
                  <Text style={styles.venueName}>{event.title}</Text>
                  <Text style={styles.venueMeta}>{event.venue_name} · {new Date(event.starts_at).toLocaleString()}</Text>
                  <Text style={[styles.eventApproval, event.approval_status === 'approved' && styles.memberTag]}>
                    {event.approval_status.toUpperCase()}
                  </Text>
                  <Pressable onPress={() => editBusinessEvent(event)} disabled={busy}>
                    <Text style={styles.textLink}>Manage event</Text>
                  </Pressable>
                </View>
              ))}
            {!establishmentDashboard.events.some((event) => new Date(event.starts_at).getTime() > Date.now()) && (
              <Text style={styles.helper}>No upcoming events. Plan one from the Events page.</Text>
            )}
          </>
          )}

          {establishmentPage === 'profile' && (
          <View style={styles.settingsCard}>
            <SectionTitle
              title={isArtistAccount ? 'Artist profile' : hasPerformanceTools ? 'Organizer profile' : 'Venue profile'}
              subtitle={isArtistAccount
                ? 'Share your artist story, music styles, booking contact, and social links.'
                : hasPerformanceTools
                  ? 'Manage your public organizer details, contact information, and social links.'
                  : 'Manage your public venue identity and customer contact details.'}
            />
            {businessLogoUrl ? <Image source={{ uri: businessLogoUrl }} style={styles.profilePhoto} /> : null}
            <PrimaryButton title="Upload profile image" onPress={() => chooseImage('establishment')} disabled={busy} />
            <Text style={styles.inputLabel}>Business name</Text>
            <TextInput value={businessName} onChangeText={setBusinessName} style={styles.input} />
            {isArtistAccount && (
              <>
                <Text style={styles.inputLabel}>Artist bio</Text>
                <TextInput
                  value={artistBio}
                  onChangeText={setArtistBio}
                  maxLength={1000}
                  multiline
                  style={[styles.input, styles.businessInput]}
                  placeholder="Tell fans about your sound and live act"
                  placeholderTextColor={colors.muted}
                />
                <Text style={styles.inputLabel}>Genres and performance styles</Text>
                <TextInput
                  value={artistGenres}
                  onChangeText={setArtistGenres}
                  style={styles.input}
                  placeholder="Afrobeats, Amapiano, live band"
                  placeholderTextColor={colors.muted}
                />
              </>
            )}
            <Text style={styles.inputLabel}>Business email</Text>
            <TextInput value={establishmentDashboard.contact_email} style={styles.input} editable={false} />
            <Text style={styles.inputLabel}>Contact phone</Text>
            <TextInput keyboardType="phone-pad" value={businessPhone} onChangeText={setBusinessPhone} style={styles.input} placeholder="+254 712 345 678" placeholderTextColor={colors.muted} />
            <Text style={styles.inputLabel}>Website</Text>
            <TextInput autoCapitalize="none" keyboardType="url" value={businessWebsite} onChangeText={setBusinessWebsite} style={styles.input} placeholder="https://example.co.ke" placeholderTextColor={colors.muted} />
            <Text style={styles.inputLabel}>Social links</Text>
            {(['instagram', 'facebook', 'tiktok', 'youtube', 'x'] as const).map((network) => (
              <TextInput
                key={network}
                autoCapitalize="none"
                keyboardType="url"
                value={businessSocialLinks[network] || ''}
                onChangeText={(value) => setBusinessSocialLinks((current) => ({ ...current, [network]: value }))}
                style={styles.input}
                placeholder={`${network} URL`}
                placeholderTextColor={colors.muted}
              />
            ))}
            <Text style={styles.helper}>{establishmentDashboard.fan_count} fans follow your profile.</Text>
            <PrimaryButton title="Save profile" onPress={saveBusinessProfile} disabled={busy} />
          </View>
          )}

          {establishmentPage === 'listings' && establishmentDashboard.verification_status === 'verified' && (
            <View style={styles.settingsCard}>
              <SectionTitle
                title={isArtistAccount ? 'Add a performance venue' : 'Add a venue'}
                subtitle={isArtistAccount
                  ? 'Create a stage listing for your upcoming performances.'
                  : 'Add venue details, guest amenities, operating hours, and booking information.'}
              />
              <TextInput value={venueName} onChangeText={setVenueName} style={styles.input} placeholder="Listing name" placeholderTextColor={colors.muted} />
              <Text style={styles.inputLabel}>Listing type</Text>
              <View style={styles.chipWrap}>
                {['bar', 'club', 'sports', 'event', 'concert', 'artist', 'other'].map((kind) => (
                  <Pill key={kind} title={kind} active={venueKind === kind} onPress={() => setVenueKind(kind)} />
                ))}
              </View>
              <TextInput value={venueNeighborhood} onChangeText={setVenueNeighborhood} style={styles.input} placeholder="Neighborhood / city" placeholderTextColor={colors.muted} />
              <TextInput value={venueAddress} onChangeText={setVenueAddress} style={[styles.input, styles.businessInput]} placeholder="Street address" placeholderTextColor={colors.muted} />
              <TextInput value={venueDescription} onChangeText={setVenueDescription} style={[styles.input, styles.businessInput]} placeholder="Event details or venue description" placeholderTextColor={colors.muted} />
              {!hasPerformanceTools && (
                <>
                  <Text style={styles.inputLabel}>Opening hours</Text>
                  <TextInput
                    value={venueOpeningHours}
                    onChangeText={setVenueOpeningHours}
                    style={styles.input}
                    placeholder="Mon–Thu 4pm–midnight, Fri–Sun 2pm–late"
                    placeholderTextColor={colors.muted}
                  />
                  <Text style={styles.inputLabel}>Reservations URL</Text>
                  <TextInput
                    value={venueReservationUrl}
                    onChangeText={setVenueReservationUrl}
                    autoCapitalize="none"
                    keyboardType="url"
                    style={styles.input}
                    placeholder="https://example.com/book"
                    placeholderTextColor={colors.muted}
                  />
                  <Text style={styles.inputLabel}>Amenities</Text>
                  <TextInput
                    value={venueAmenities}
                    onChangeText={setVenueAmenities}
                    style={styles.input}
                    placeholder="Outdoor seating, parking, live music"
                    placeholderTextColor={colors.muted}
                  />
                </>
              )}
              <PrimaryButton title="Upload event or venue photo" onPress={() => chooseImage('venue')} disabled={busy} />
              {venueImageUrl ? <Image source={{ uri: venueImageUrl }} style={styles.profilePhoto} /> : null}
              <PrimaryButton title="Add gallery photo or video" onPress={() => chooseImage('gallery')} disabled={busy} />
              <View style={styles.galleryRow}>
                {venueMediaUrls.map((url) => (
                  url.includes('/video/upload/')
                    ? <Pressable key={url} style={styles.galleryVideo} onPress={() => Linking.openURL(url).catch((error) => setNotice(message(error)))}><Text style={styles.textLink}>▶ Video</Text></Pressable>
                    : <Image key={url} source={{ uri: url }} style={styles.galleryImage} />
                ))}
              </View>
              <Text style={styles.inputLabel}>Pin the venue or performance location</Text>
              <LeafletMap
                heat={[]}
                venues={[]}
                theme={mode}
                selectable
                selectedLocation={venueLocation}
                onLocationSelected={(location) => {
                  setVenueLocation(location);
                  setVenueLatitude(String(location.latitude));
                  setVenueLongitude(String(location.longitude));
                }}
              />
              <View style={styles.metricRow}>
                <TextInput value={venueLatitude} onChangeText={setVenueLatitude} keyboardType="decimal-pad" style={[styles.input, styles.coordinateInput]} placeholder="Latitude" placeholderTextColor={colors.muted} />
                <TextInput value={venueLongitude} onChangeText={setVenueLongitude} keyboardType="decimal-pad" style={[styles.input, styles.coordinateInput]} placeholder="Longitude" placeholderTextColor={colors.muted} />
              </View>
              <Text style={styles.helper}>
                {venueLocation
                  ? `Pinned at ${venueLocation.latitude.toFixed(5)}, ${venueLocation.longitude.toFixed(5)}`
                  : 'Tap the map to set the pin, or enter coordinates below.'}
              </Text>
              <PrimaryButton title="Publish listing" onPress={createBusinessVenue} disabled={busy || !venueName.trim() || !venueNeighborhood.trim()} />
            </View>
          )}

          {establishmentPage === 'events' && establishmentDashboard.verification_status === 'verified' && (
            <View style={styles.settingsCard}>
              <SectionTitle
                title={editingEventId === null ? 'Plan a future event' : 'Manage event'}
                subtitle={editingEventId === null
                  ? 'Approved events are searchable before their event-day map pin appears'
                  : 'Update event details, location, ticket link, and poster.'}
              />
              <TextInput value={eventTitle} onChangeText={setEventTitle} style={styles.input} placeholder="Event name" placeholderTextColor={colors.muted} />
              <TextInput value={eventDescription} onChangeText={setEventDescription} style={[styles.input, styles.businessInput]} placeholder="Event details" placeholderTextColor={colors.muted} multiline />
              <Text style={styles.inputLabel}>Choose your venue</Text>
              <View style={styles.chipWrap}>
                {establishmentDashboard.venues.filter((venue) => venue.is_active).map((venue) => (
                  <Pill
                    key={venue.id}
                    title={venue.name}
                    active={eventVenueId === String(venue.id)}
                    onPress={() => {
                      setEventVenueId(String(venue.id));
                      if (typeof venue.latitude === 'number' && typeof venue.longitude === 'number') {
                        setEventLocation({ latitude: venue.latitude, longitude: venue.longitude });
                      }
                    }}
                  />
                ))}
              </View>
              {establishmentDashboard.venues.filter((venue) => venue.is_active).length === 0 && (
                <Text style={styles.helper}>Create and publish an active venue listing before planning an event.</Text>
              )}
              <Text style={styles.inputLabel}>Pin the event location</Text>
              <LeafletMap
                heat={[]}
                venues={[]}
                theme={mode}
                selectable
                selectedLocation={eventLocation}
                onLocationSelected={setEventLocation}
              />
              <Text style={styles.helper}>
                {eventLocation
                  ? `Event pin: ${eventLocation.latitude.toFixed(5)}, ${eventLocation.longitude.toFixed(5)}`
                  : 'Tap the map to set the event pin. This can be different from the selected venue.'}
              </Text>
              <Text style={styles.inputLabel}>Starts · local date and time</Text>
              <TextInput value={eventStartsAt} onChangeText={setEventStartsAt} style={styles.input} placeholder="YYYY-MM-DDTHH:mm" placeholderTextColor={colors.muted} />
              <Text style={styles.inputLabel}>Ends · local date and time</Text>
              <TextInput value={eventEndsAt} onChangeText={setEventEndsAt} style={styles.input} placeholder="YYYY-MM-DDTHH:mm" placeholderTextColor={colors.muted} />
              <PrimaryButton title="Upload event poster" onPress={() => chooseImage('event')} disabled={busy} />
              {eventPosterUrl ? <Image source={{ uri: eventPosterUrl }} style={styles.venueImage} /> : null}
              <Text style={styles.inputLabel}>Ticket purchase URL</Text>
              <TextInput autoCapitalize="none" keyboardType="url" value={eventTicketUrl} onChangeText={setEventTicketUrl} style={styles.input} placeholder="https://tickets.example.com/event" placeholderTextColor={colors.muted} />
              <PrimaryButton
                title={editingEventId === null ? 'Submit event for approval' : 'Save event changes'}
                onPress={createBusinessEvent}
                disabled={busy || !eventTitle.trim() || !eventVenueId || !eventPosterUrl || !eventTicketUrl.trim()}
              />
              {editingEventId !== null && (
                <Pressable onPress={clearEventForm} disabled={busy} style={styles.outlineButton}>
                  <Text style={styles.outlineButtonText}>Cancel editing</Text>
                </Pressable>
              )}
              <Text style={styles.helper}>A superadmin must approve the poster, details, and ticket link before the event appears in search.</Text>
            </View>
          )}

          {establishmentPage === 'listings' && (
          <>
            <SectionTitle
              title={isArtistAccount ? 'Your performance stages' : 'Your venue listings'}
              subtitle={isArtistAccount
                ? 'Manage the stages and locations attached to your performances.'
                : 'Manage amenities, reservations, check-ins, offers, and map placement.'}
            />
            {establishmentDashboard.venues.map((venue) => (
            <View key={venue.id} style={styles.venueCard}>
              {venue.image_url ? <Image source={{ uri: venue.image_url }} style={styles.venueImage} /> : null}
              {venue.media_urls && venue.media_urls.length > 0 && (
                <View style={styles.galleryRow}>
                  {venue.media_urls.map((url) => (
                    url.includes('/video/upload/')
                      ? <Pressable key={url} style={styles.galleryVideo} onPress={() => Linking.openURL(url).catch((error) => setNotice(message(error)))}><Text style={styles.textLink}>▶ Video</Text></Pressable>
                      : <Image key={url} source={{ uri: url }} style={styles.galleryImage} />
                  ))}
                </View>
              )}
              {establishmentDashboard.establishment_type !== 'artist' && (
                <>
                  <Text style={styles.inputLabel}>Opening hours</Text>
                  <TextInput
                    defaultValue={venue.opening_hours || ''}
                    onEndEditing={(event) => {
                      if (event.nativeEvent.text !== (venue.opening_hours || '')) {
                        updateBusinessVenue(venue.id, { opening_hours: event.nativeEvent.text });
                      }
                    }}
                    style={styles.input}
                    placeholder="Add opening hours"
                    placeholderTextColor={colors.muted}
                  />
                  <Text style={styles.inputLabel}>Reservations URL</Text>
                  <TextInput
                    defaultValue={venue.reservation_url || ''}
                    autoCapitalize="none"
                    keyboardType="url"
                    onEndEditing={(event) => {
                      if (event.nativeEvent.text !== (venue.reservation_url || '')) {
                        updateBusinessVenue(venue.id, { reservation_url: event.nativeEvent.text });
                      }
                    }}
                    style={styles.input}
                    placeholder="https://example.com/book"
                    placeholderTextColor={colors.muted}
                  />
                  <Text style={styles.inputLabel}>Amenities</Text>
                  <TextInput
                    defaultValue={(venue.amenities || []).join(', ')}
                    onEndEditing={(event) => {
                      const amenities = event.nativeEvent.text.split(',').map((item) => item.trim()).filter(Boolean);
                      if (JSON.stringify(amenities) !== JSON.stringify(venue.amenities || [])) {
                        updateBusinessVenue(venue.id, { amenities });
                      }
                    }}
                    style={styles.input}
                    placeholder="Outdoor seating, parking, live music"
                    placeholderTextColor={colors.muted}
                  />
                </>
              )}
              <View style={styles.venueHeader}>
                <View style={styles.venueMain}>
                  <Text style={styles.venueName}>{venue.name}</Text>
                  <Text style={styles.venueMeta}>{venue.kind} · {venue.neighborhood}{venue.address ? ` · ${venue.address}` : ''}</Text>
                  <Text style={styles.venueMeta}>{venue.live_checkins} live check-ins · {venue.fan_count} fans</Text>
                </View>
                <Text style={styles.memberTag}>{venue.is_active ? 'ACTIVE' : 'HIDDEN'}</Text>
              </View>
              <View style={styles.venueFooter}>
                <Text style={styles.trend}>{venue.is_featured ? 'Featured on map' : 'Standard placement'}</Text>
                <Pressable onPress={() => updateBusinessVenue(venue.id, { is_featured: !venue.is_featured })} disabled={busy || establishmentDashboard.verification_status !== 'verified'}>
                  <Text style={styles.textLink}>{venue.is_featured ? 'Unfeature' : 'Feature'}</Text>
                </Pressable>
                <Pressable onPress={() => updateBusinessVenue(venue.id, { is_active: !venue.is_active })} disabled={busy || establishmentDashboard.verification_status !== 'verified'}>
                  <Text style={styles.textLink}>{venue.is_active ? 'Hide' : 'Publish'}</Text>
                </Pressable>
              </View>
              <Text style={styles.inputLabel}>Tonight's status</Text>
              <View style={styles.chipWrap}>
                {(['Poppin', 'Chill', 'Packed'] as const).map((status) => (
                  <Pill
                    key={status}
                    title={status}
                    active={venue.crowd_level === status}
                    onPress={() => updateBusinessVenue(venue.id, { crowd_level: status })}
                  />
                ))}
              </View>
            </View>
            ))}
            {establishmentDashboard.venues.length === 0 && (
              <Text style={styles.helper}>
                {establishmentDashboard.verification_status === 'verified'
                  ? 'No listings yet. Use Add a venue or event above to create your first listing.'
                  : 'An administrator must verify your account before you can create listings.'}
              </Text>
            )}
          </>
          )}
          {establishmentPage === 'events' && (
          <>
            <SectionTitle
              title={isArtistAccount ? 'Performance calendar' : 'Events calendar'}
              subtitle={isArtistAccount
                ? 'Keep track of your live sets and upcoming performance dates.'
                : 'Your approved events appear on their scheduled dates.'}
            />
            <EventMonthCalendar events={establishmentDashboard.events} />
            <SectionTitle
              title={isArtistAccount ? 'Your performances' : 'Your events'}
              subtitle="Superadmin approval is required before public discovery"
            />
            {establishmentDashboard.events.map((event) => (
            <View key={event.id} style={styles.eventCard}>
              {event.poster_url ? <Image source={{ uri: event.poster_url }} style={styles.eventPoster} /> : null}
              <Text style={styles.venueName}>{event.title}</Text>
              <Text style={styles.venueMeta}>{event.venue_name} · {new Date(event.starts_at).toLocaleString()}</Text>
              <Text style={styles.venueMeta}>{event.fan_count} fans</Text>
              <Text style={[styles.eventApproval, event.approval_status === 'approved' && styles.memberTag]}>
                {event.approval_status.toUpperCase()}
              </Text>
              <Pressable onPress={() => editBusinessEvent(event)} disabled={busy}>
                <Text style={styles.textLink}>Edit event details and poster</Text>
              </Pressable>
            </View>
            ))}
            {establishmentDashboard.events.length === 0 && (
              <Text style={styles.helper}>No event submissions yet.</Text>
            )}
          </>
          )}
          <View style={styles.legalLinkRow}>
            <Pressable onPress={() => setLegalDocument('terms')}>
              <Text style={styles.textLink}>Terms of Service</Text>
            </Pressable>
            <Text style={styles.helper}> · </Text>
            <Pressable onPress={() => setLegalDocument('privacy')}>
              <Text style={styles.textLink}>Data Privacy Notice</Text>
            </Pressable>
          </View>
          {!!notice && <Text style={styles.notice}>{notice}</Text>}
        </ScrollView>
        </KeyboardAvoidingView>
        <LegalDocumentModal document={legalDocument} onClose={() => setLegalDocument(null)} />
      </SafeAreaView>
    );
  }

  if (!dashboard) return null;
  const tonightVenues = dashboard.venues.filter((venue) => matchesVenueSearch(venue, tonightSearch));
  const tonightEvents = events.filter((event) => matchesVenueSearch({
    title: event.title,
    description: event.description,
    neighborhood: event.neighborhood,
    address: event.address,
    name: event.organizer_name,
  }, tonightSearch));
  const mapVenues = [...heatmap.venues, ...heatmap.map_events]
    .filter((venue) => matchesVenueSearch(venue, mapSearch));
  const mapEvents = events.filter((event) => matchesVenueSearch({
    title: event.title,
    description: event.description,
    neighborhood: event.neighborhood,
    address: event.address,
    name: event.organizer_name,
  }, mapSearch));
  const memberMapVenues: import('./leafletDocument').HeatVenue[] = memberProfile?.location
    && typeof memberProfile.location.latitude === 'number'
    && typeof memberProfile.location.longitude === 'number'
    ? [{
        id: -memberProfile.user_id,
        name: memberProfile.location.venue_name || memberProfile.username,
        kind: 'crew member',
        neighborhood: memberProfile.location.neighborhood || undefined,
        latitude: memberProfile.location.latitude,
        longitude: memberProfile.location.longitude,
        featured: false,
        activity_level: 0,
      }]
    : [];
  const selectedFavoriteEvents = selectedFavorite
    ? favoritesData.upcoming_events.filter((event) => {
        if (selectedFavorite.kind === 'venue') return event.venue === selectedFavorite.id;
        if (selectedFavorite.kind === 'event') return event.id === selectedFavorite.id;
        return event.organizer_name === selectedFavorite.name;
      })
    : [];
  const selectedFavoriteVenue = selectedFavorite?.kind === 'venue'
    ? heatmap.venues.find((venue) => venue.id === selectedFavorite.id)
    : undefined;
  const unreadChatCount = conversations.reduce((total, conversation) => total + conversation.unread_count, 0);
  const activeOuting = dashboard.outings.find((outing) =>
    outing.is_member && outing.is_active && new Date(outing.ends_at).getTime() > Date.now());
  const isLocationSharing = dashboard.user.share_location && dashboard.locations.some((pin) =>
    pin.username === dashboard.user.username && new Date(pin.expires_at).getTime() > Date.now());
  const fullscreenMapVenues = (mapFullscreenSource === 'Tonight'
    ? [...heatmap.venues, ...heatmap.map_events].filter((venue) => matchesVenueSearch(venue, tonightSearch))
    : mapVenues).map((venue) => ({
      ...venue,
      is_favorited: venue.listing_type === 'event'
        ? isFavorite('event', venue.event_id || 0)
        : isFavorite('venue', venue.id),
    }));

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <KeyboardAvoidingView style={styles.appLayout} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
      >
        <View style={styles.header}>
          <View style={styles.headerBrandRow}>
            {Platform.OS === 'android' && (
              <Pressable
                style={styles.androidMenuButton}
                onPress={() => setAndroidMenuOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Open navigation menu"
              >
                <Text style={styles.androidMenuIcon}>☰</Text>
              </Pressable>
            )}
            <View style={styles.brandLockup}>
              <View>
                <Text style={styles.eyebrow}>GOOD NIGHTS, SAFER TOGETHER</Text>
                <Text style={styles.brand}>Klink!</Text>
              </View>
            </View>
          </View>
          <View style={styles.headerActions}>
            {Platform.OS !== 'android' && (
              <Pressable
                style={styles.chatShortcut}
                onPress={() => openSection('Calendar')}
                accessibilityRole="button"
                accessibilityLabel={calendarEvents.length ? `Open event calendar, ${calendarEvents.length} saved events` : 'Open event calendar'}
              >
                <Text style={styles.chatShortcutIcon}>▦</Text>
                {calendarEvents.length > 0 && (
                  <View style={styles.chatBadge}>
                    <Text style={styles.chatBadgeText}>{calendarEvents.length > 99 ? '99+' : calendarEvents.length}</Text>
                  </View>
                )}
              </Pressable>
            )}
            <Pressable
              style={styles.chatShortcut}
              onPress={() => openSection('Chat')}
              accessibilityRole="button"
              accessibilityLabel={unreadChatCount ? `Open chats, ${unreadChatCount} unread messages` : 'Open chats'}
            >
              <Text style={styles.chatShortcutIcon}>✉</Text>
              {unreadChatCount > 0 && (
                <View style={styles.chatBadge}>
                  <Text style={styles.chatBadgeText}>{unreadChatCount > 99 ? '99+' : unreadChatCount}</Text>
                </View>
              )}
            </Pressable>
            <Pressable style={styles.profile} onPress={() => openSection('Profile')}>
              {dashboard.user.profile_photo_url ? (
                <Image source={{ uri: dashboard.user.profile_photo_url }} style={styles.profileAvatarImage} />
              ) : (
                <Text style={styles.profileText}>{dashboard.user.username.slice(0, 2).toUpperCase()}</Text>
              )}
            </Pressable>
          </View>
        </View>

        {!!notice && (
          <Pressable style={styles.noticeBanner} onPress={() => setNotice('')}>
            <Text style={styles.noticeText}>{notice}</Text>
          </Pressable>
        )}
        {busy && <ActivityIndicator color={colors.lilac} style={styles.spinner} />}

        {section === 'Tonight' && (
          <>
            <SectionTitle title="Find tonight" subtitle="Search concerts, artists, events, and venues" />
            <TextInput
              value={tonightSearch}
              onChangeText={setTonightSearch}
              style={styles.input}
              placeholder="Search events, performers, or venues"
              placeholderTextColor={colors.muted}
              accessibilityLabel="Search tonight's venues and events"
            />
            <View style={styles.searchMap}>
              <MapPlaceSearch onSelect={setMapPlaceFocus} />
              <Pressable
                style={styles.mapExpandButton}
                onPress={() => {
                  setMapFullscreenSource('Tonight');
                  setMapFullscreenOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Expand home map to full screen"
              >
                <Text style={styles.mapExpandButtonText}>Expand map ⛶</Text>
              </Pressable>
              <LeafletMap
                heat={heatmap.heat}
                focusLocation={mapPlaceFocus}
                theme={mode}
                venues={[...heatmap.venues, ...heatmap.map_events]
                  .filter((venue) => matchesVenueSearch(venue, tonightSearch))
                  .map((venue) => ({
                    ...venue,
                    is_favorited: venue.listing_type === 'event'
                      ? isFavorite('event', venue.event_id || 0)
                      : isFavorite('venue', venue.id),
                  }))}
                onTicketClick={(eventId) => openEventTickets(eventId)}
                onFavoriteToggle={(kind, id) => toggleFavorite(kind, id, isFavorite(kind, id))}
                onSocialLink={openSocialLink}
              />
            </View>
            {tonightVenues.length === 0 && <Text style={styles.helper}>No listings match that search.</Text>}
            <SectionTitle title="Upcoming events" subtitle="Approved events stay searchable before their event-day map pin appears" />
            {tonightEvents.map((event) => (
              <EventCard
                key={event.id}
                event={event}
                disabled={busy}
                onDetails={() => openEventDetails(event)}
                onTickets={() => openEventTickets(event.id)}
                isFavorite={isFavorite('event', event.id)}
                onFavorite={() => toggleFavorite('event', event.id, isFavorite('event', event.id))}
                isOnCalendar={calendarEvents.some((item) => item.id === event.id)}
                onCalendar={() => toggleEventCalendar(event)}
                onSocialLink={openSocialLink}
              />
            ))}
            {tonightEvents.length === 0 && <Text style={styles.helper}>No upcoming events match that search.</Text>}

            <View style={styles.heroCard}>
              <View style={styles.heroTop}>
                <View>
                  <Text style={styles.sectionKicker}>YOUR NIGHT OUT</Text>
                  <Text style={styles.heroTitle}>Your crew, in sync.</Text>
                </View>
                <View style={styles.liveTag}><View style={styles.liveDot} /><Text style={styles.liveText}>LIVE</Text></View>
              </View>
              <Text style={styles.heroCopy}>
                {dashboard.friends.length} friends in your crew · {dashboard.venues.length} spots around town
              </Text>
              <View style={styles.locationPanel}>
                <Text style={styles.locationIcon}>⌖</Text>
                <View style={styles.locationCopy}>
                  <Text style={styles.locationTitle}>Location sharing {dashboard.user.share_location ? 'is on' : 'is off'}</Text>
                  <Text style={styles.locationHint}>Only people you choose can see your pin.</Text>
                </View>
              </View>
              <View style={styles.buttonRow}>
                <PrimaryButton
                  title={isLocationSharing ? 'Sharing location' : 'Share my location'}
                  onPress={() => shareLocation()}
                  disabled={busy || !dashboard.user.share_location}
                  active={isLocationSharing}
                />
                <Pressable style={styles.outlineButton} onPress={stopSharing} disabled={busy}>
                  <Text style={styles.outlineButtonText}>Hide pin</Text>
                </Pressable>
              </View>
              <Pressable
                style={[styles.outingButton, activeOuting && styles.outingButtonActive]}
                onPress={createOuting}
                disabled={busy}
              >
                <Text style={[styles.outingButtonText, activeOuting && styles.outingButtonTextActive]}>
                  {activeOuting ? `●  Night Out active · ${activeOuting.title}` : '＋  Start a Night Out'}
                </Text>
              </Pressable>
            </View>

              <SectionTitle title="Crew check-ins" subtitle="Only pins you're allowed to see show here" />
              {dashboard.locations.filter((pin) => pin.username !== dashboard.user.username
                && friends.some((friend) => friend.username === pin.username)).map((pin) => {
                const crewMember = friends.find((friend) => friend.username === pin.username);
                return (
                <Pressable key={pin.username} style={styles.checkinCard} onPress={() => crewMember && openMemberProfile(crewMember.user_id)}>
                  <View style={styles.checkinMarker}><Text style={styles.checkinMarkerText}>⌖</Text></View>
                  <View style={styles.venueMain}>
                    <Text style={styles.venueName}>{pin.username}{pin.fuzzed ? ' · nearby' : ''}</Text>
                    <Text style={styles.venueMeta}>{pin.venue_name || pin.neighborhood || 'Sharing a location'}{pin.drink ? ` · ${pin.drink}` : ''}</Text>
                  </View>
                  <Text style={styles.checkinLive}>LIVE</Text>
                </Pressable>
              )})}
              {dashboard.locations.filter((pin) => pin.username !== dashboard.user.username).length === 0 && (
                <Text style={styles.helper}>No crew pins yet. Invite friends and share your location when you are ready.</Text>
              )}

              <SectionTitle title="What's in your glass?" subtitle="A quick status your crew can see" />
              <View style={styles.addFriendRow}>
                <TextInput
                  value={drinkInput}
                  onChangeText={setDrinkInput}
                  maxLength={80}
                  style={[styles.input, styles.friendInput]}
                  placeholder="Type any drink or beverage"
                  placeholderTextColor={colors.muted}
                  accessibilityLabel="Enter a custom drink status"
                  onSubmitEditing={() => drinkInput.trim() && updateDrink(drinkInput.trim())}
                />
                <Pressable
                  style={styles.smallButton}
                  onPress={() => drinkInput.trim() && updateDrink(drinkInput.trim())}
                  disabled={busy || !drinkInput.trim()}
                >
                  <Text style={styles.smallButtonText}>Set</Text>
                </Pressable>
              </View>
            <View style={styles.chipWrap}>
              {drinks.map((drink) => (
                <Pill key={drink} title={drink} active={dashboard.user.current_drink === drink} onPress={() => updateDrink(drink)} />
              ))}
            </View>

            <SectionTitle title="Spots with a pulse" subtitle="Vibe checks from around the neighborhood" />
            {tonightVenues.map((venue) => (
              <View key={venue.id} style={styles.venueCard}>
                {venue.image_url ? <Image source={{ uri: venue.image_url }} style={styles.venueImage} /> : null}
                {venue.media_urls && venue.media_urls.length > 0 && (
                  <View style={styles.galleryRow}>
                    {venue.media_urls.map((url) => (
                      url.includes('/video/upload/')
                        ? <Pressable key={url} style={styles.galleryVideo} onPress={() => Linking.openURL(url).catch((error) => setNotice(message(error)))}><Text style={styles.textLink}>▶ Video</Text></Pressable>
                        : <Image key={url} source={{ uri: url }} style={styles.galleryImage} />
                    ))}
                  </View>
                )}
                <View style={styles.venueHeader}>
                  <View style={styles.venueIcon}><Text style={styles.venueIconText}>✦</Text></View>
                  <View style={styles.venueMain}>
                    <Text style={styles.venueName}>{venue.name}</Text>
                    <Text style={styles.venueMeta}>{venue.neighborhood}  ·  {venue.vibe}</Text>
                  </View>
                  <Text style={styles.crowdTag}>{venue.crowd_level}</Text>
                </View>
                <View style={styles.venueFooter}>
                  <Text style={styles.trend}>Trending: {venue.trending_drink}</Text>
                  <Pressable
                    onPress={() => toggleFavorite('venue', venue.id, isFavorite('venue', venue.id))}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={isFavorite('venue', venue.id) ? `Remove ${venue.name} from favorites` : `Add ${venue.name} to favorites`}
                  >
                    <Text style={styles.textLink}>{isFavorite('venue', venue.id) ? '♥ Saved' : '♡ Favorite'}</Text>
                  </Pressable>
                  <Pressable onPress={() => shareLocation(venue)} disabled={busy}>
                    <Text style={styles.textLink}>Check in</Text>
                  </Pressable>
                </View>
                {venue.is_partner && (
                  <View style={styles.partnerBox}>
                    <Text style={styles.partnerLabel}>BUDDY PARTNER</Text>
                    <Text style={styles.partnerOffer}>{venue.partner_offer}</Text>
                    <Pressable style={styles.partnerButton} onPress={() => claimOffer(venue)} disabled={busy}>
                      <Text style={styles.partnerButtonText}>Claim a 30-min offer</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            ))}

            <SectionTitle title="Tonight's outings" subtitle="Friends can join in one tap" />
            {dashboard.outings.length === 0 && <Text style={styles.helper}>No active outings yet. Start one and bring your crew together.</Text>}
            {dashboard.outings.map((outing) => (
              <View key={outing.id} style={styles.outingCard}>
                <View style={styles.venueMain}>
                  <Text style={styles.venueName}>{outing.title}</Text>
                  <Text style={styles.venueMeta}>{outing.venue_name || 'Venue TBD'} · {outing.member_names.length} in the group</Text>
                </View>
                {!outing.is_member && (
                  <Pressable onPress={() => joinOuting(outing)} style={styles.smallButton}>
                    <Text style={styles.smallButtonText}>Join</Text>
                  </Pressable>
                )}
                {outing.is_member && outing.host_name === dashboard.user.username ? (
                  <Pressable onPress={() => endOuting(outing)} style={styles.smallButton} disabled={busy}>
                    <Text style={styles.smallButtonText}>End Night Out</Text>
                  </Pressable>
                ) : outing.is_member ? <Text style={styles.memberTag}>YOU'RE IN</Text> : null}
              </View>
            ))}
          </>
        )}

        {section === 'Discover' && (
          <>
            <View style={styles.heroCard}>
              <Text style={styles.sectionKicker}>MEET PEOPLE NEAR YOU</Text>
              <Text style={styles.heroTitle}>A mutual yes to link up.</Text>
              <Text style={styles.heroCopy}>
                Only opted-in adults appear. Your exact location is never shared, and you only match when both people like each other.
              </Text>
              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingTitle}>Open to meet</Text>
                  <Text style={styles.settingHint}>Requires an active, temporary location pin.</Text>
                </View>
                <Switch
                  value={dashboard.user.open_to_meet}
                  onValueChange={(value) => updateDiscoverySettings({ open_to_meet: value })}
                  trackColor={{ false: colors.border, true: colors.lilac }}
                  thumbColor="#FFFFFF"
                />
              </View>
              <Text style={styles.settingTitle}>Search radius · {dashboard.user.discovery_radius_km} km</Text>
              <View style={styles.chipWrap}>
                {[2, 5, 10, 20, 50, 100].map((radius) => (
                  <Pill
                    key={radius}
                    title={`${radius} km`}
                    active={dashboard.user.discovery_radius_km === radius}
                    onPress={() => updateDiscoverySettings({ radius_km: radius })}
                  />
                ))}
              </View>
              <TextInput
                defaultValue={dashboard.user.bio}
                maxLength={240}
                onEndEditing={(event) => {
                  if (event.nativeEvent.text !== dashboard.user.bio) {
                    updateDiscoverySettings({ bio: event.nativeEvent.text });
                  }
                }}
                style={[styles.input, styles.businessInput]}
                placeholder="A short intro (optional)"
                placeholderTextColor={colors.muted}
              />
            </View>

            <View style={styles.settingsCard}>
              <SectionTitle title="Night Out photos" subtitle="Temporary photos used on Discover and visible to crew and nearby opted-in users." />
              <View style={styles.storyActions}>
                <StoryAvatar
                  name={dashboard.user.username}
                  imageUrl={dashboard.user.profile_photo_url}
                  stories={dashboard.user.stories}
                  size={54}
                  onPress={() => openStories(dashboard.user.username, dashboard.user.stories)}
                />
                <Pressable
                  style={styles.smallButton}
                  onPress={() => chooseImage('night_out', 'camera')}
                  disabled={busy}
                >
                  <Text style={styles.smallButtonText}>Take photo</Text>
                </Pressable>
                <Pressable
                  style={styles.smallButton}
                  onPress={() => chooseImage('night_out', 'library')}
                  disabled={busy}
                >
                  <Text style={styles.smallButtonText}>Upload photo</Text>
                </Pressable>
              </View>
              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingTitle}>Also use for Discover</Text>
                  <Text style={styles.settingHint}>Let nearby drinking buddies see this photo on your swipe profile.</Text>
                </View>
                <Switch
                  value={usePhotoOnDiscover}
                  onValueChange={setUsePhotoOnDiscover}
                  trackColor={{ false: colors.border, true: colors.lilac }}
                  thumbColor="#FFFFFF"
                />
              </View>
              <Text style={styles.helper}>
                {activeOuting
                  ? `Your photo will also appear in ${activeOuting.title}. All story photos disappear after 24 hours.`
                  : 'Post a story photo now; your crew can see it during Night Out. It disappears after 24 hours.'}
              </Text>
            </View>

            <SectionTitle title="Your matches" subtitle="You only connect after a mutual like" />
            {matches.map((match) => (
              <View key={match.user_id} style={styles.friendCard}>
                <Pressable style={styles.friendMeta} onPress={() => openMemberProfile(match.user_id)}>
                  <Text style={styles.friendName}>♥  {match.username}</Text>
                  <Text style={styles.friendDrink}>You matched · Start a conversation</Text>
                </Pressable>
                <Pressable style={styles.cheersButton} onPress={() => startDirectChat(match.user_id)} disabled={busy}>
                  <Text style={styles.cheersText}>Chat</Text>
                </Pressable>
              </View>
            ))}
            {matches.length === 0 && <Text style={styles.helper}>No mutual matches yet. Keep exploring when you're ready.</Text>}

            <SectionTitle title="People nearby" subtitle={`${cards.length} opted-in people in your radius`} />
            {!dashboard.user.open_to_meet ? (
              <Text style={styles.helper}>Turn on Open to meet to discover nearby people. Share your location only for the time you choose.</Text>
            ) : cards.length === 0 ? (
              <Text style={styles.helper}>No one is available in this radius right now. Try a wider radius later.</Text>
            ) : (
              <View style={styles.discoveryCard}>
                <StoryAvatar
                  name={cards[0].username}
                  imageUrl={cards[0].profile_photo_url}
                  stories={cards[0].stories}
                  size={76}
                  onPress={() => openStories(cards[0].username, cards[0].stories)}
                />
                {cards[0].discover_photos.length > 0 && (
                  <>
                    <ScrollView
                      horizontal
                      pagingEnabled
                      showsHorizontalScrollIndicator={false}
                      style={styles.discoverPhotoPager}
                      onMomentumScrollEnd={(event) => {
                        setDiscoveryPhotoIndex(Math.round(event.nativeEvent.contentOffset.x / 240));
                      }}
                    >
                      {cards[0].discover_photos.map((url, index) => (
                        <Image
                          key={`${url}-${index}`}
                          source={{ uri: url }}
                          style={styles.discoveryPhoto}
                          accessibilityLabel={`${cards[0].username}'s Discover photo ${index + 1}`}
                        />
                      ))}
                    </ScrollView>
                    <Text style={styles.discoveryPhotoCount}>
                      Discover photo {Math.min(discoveryPhotoIndex + 1, cards[0].discover_photos.length)} of {cards[0].discover_photos.length}
                    </Text>
                  </>
                )}
                <Text style={styles.discoveryName}>{cards[0].username}{cards[0].age ? `, ${cards[0].age}` : ''}</Text>
                <Text style={styles.discoveryDistance}>About {cards[0].distance_km} km away</Text>
                {!!cards[0].venue_name && <Text style={styles.discoveryVenue}>Checked in at {cards[0].venue_name}</Text>}
                {!!cards[0].bio && <Text style={styles.discoveryBio}>{cards[0].bio}</Text>}
                {!!cards[0].drink && <Text style={styles.discoveryDrink}>In their glass: {cards[0].drink}</Text>}
                <View style={styles.swipeRow}>
                  <Pressable style={styles.passButton} onPress={() => swipe(cards[0], 'pass')} disabled={busy}>
                    <Text style={styles.passText}>← Pass</Text>
                  </Pressable>
                  <Pressable style={styles.likeButton} onPress={() => swipe(cards[0], 'like')} disabled={busy}>
                    <Text style={styles.likeText}>Like →</Text>
                  </Pressable>
                </View>
                <Pressable style={styles.blockLink} onPress={() => blockDiscoveryUser(cards[0])} disabled={busy}>
                  <Text style={styles.blockLinkText}>Block this profile</Text>
                </Pressable>
              </View>
            )}
          </>
        )}

        {section === 'Member' && (
          memberProfile ? (
            <>
              <Pressable style={styles.backLink} onPress={() => setSection('Crew')}>
                <Text style={styles.textLink}>← Back</Text>
              </Pressable>
              <View style={styles.memberProfileCard}>
                <StoryAvatar
                  name={memberProfile.username}
                  imageUrl={memberProfile.profile_photo_url}
                  stories={memberProfile.stories}
                  size={92}
                  onPress={() => openStories(memberProfile.username, memberProfile.stories)}
                />
                <Text style={styles.heroTitle}>{memberProfile.first_name || memberProfile.username}{memberProfile.last_name ? ` ${memberProfile.last_name}` : ''}</Text>
                <Text style={styles.venueMeta}>@{memberProfile.username}</Text>
                {!!memberProfile.bio && <Text style={styles.discoveryBio}>{memberProfile.bio}</Text>}
                {!!memberProfile.current_drink && <Text style={styles.discoveryDrink}>In their glass: {memberProfile.current_drink}</Text>}
                <View style={styles.buttonRow}>
                  <PrimaryButton title="Message" onPress={() => startDirectChat(memberProfile.user_id)} disabled={busy} />
                </View>
              </View>
              <SectionTitle title="Current location" subtitle="Visible only according to their location-sharing settings" />
              {memberProfile.location ? (
                <>
                  <Text style={styles.helper}>
                    {memberProfile.location.fuzzed ? 'Approximate location' : 'Shared location'}
                    {memberProfile.location.venue_name
                      ? ` · ${memberProfile.location.venue_name}`
                      : memberProfile.location.neighborhood ? ` · ${memberProfile.location.neighborhood}` : ''}
                    {memberProfile.location.drink ? ` · ${memberProfile.location.drink}` : ''}
                  </Text>
                  {memberMapVenues.length > 0
                    ? <LeafletMap heat={[]} venues={memberMapVenues} theme={mode} />
                    : <Text style={styles.helper}>Their shared pin does not include coordinates visible to you.</Text>}
                </>
              ) : (
                <Text style={styles.helper}>No current location is being shared with you.</Text>
              )}
              <SectionTitle title="Photos" subtitle={`${memberProfile.photos.length} shared photo${memberProfile.photos.length === 1 ? '' : 's'}`} />
              <View style={styles.photoGrid}>
                {memberProfile.photos.map((photo) => (
                  <Image key={photo.id} source={{ uri: photo.image_url }} style={styles.memberPhoto} />
                ))}
              </View>
              {memberProfile.photos.length === 0 && <Text style={styles.helper}>No photos shared yet.</Text>}
            </>
          ) : (
            <Text style={styles.helper}>Loading profile…</Text>
          )
        )}

        {section === 'Chat' && (
          activeConversation ? (
            <>
              <View style={styles.chatHeader}>
                <Pressable onPress={() => setActiveConversation(null)} style={styles.backLink}>
                  <Text style={styles.textLink}>← Chats</Text>
                </Pressable>
                <View style={styles.chatHeaderTitle}>
                  <Text style={styles.sectionTitle}>{activeConversation.title}</Text>
                  <Text style={styles.sectionSubtitle}>{activeConversation.participants.map((participant) => participant.username).join(', ')}</Text>
                </View>
              </View>
              <View style={styles.chatMessages}>
                {chatMessages.map((chatMessage) => {
                  const ownMessage = chatMessage.sender === dashboard.user.username;
                  return (
                    <View key={chatMessage.id} style={[styles.chatBubble, ownMessage ? styles.chatBubbleOwn : styles.chatBubbleOther]}>
                      {!ownMessage && <Text style={styles.chatSender}>{chatMessage.sender}</Text>}
                      <Text style={styles.chatBody}>{chatMessage.body}</Text>
                      <Text style={styles.chatTime}>{new Date(chatMessage.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                    </View>
                  );
                })}
                {chatMessages.length === 0 && <Text style={styles.helper}>Say hello to start the conversation.</Text>}
              </View>
              <View style={styles.chatComposer}>
                <TextInput
                  value={chatDraft}
                  onChangeText={setChatDraft}
                  style={[styles.input, styles.chatInput]}
                  placeholder="Write a message"
                  placeholderTextColor={colors.muted}
                  maxLength={2000}
                  multiline
                />
                <Pressable style={styles.smallButton} onPress={sendChatMessage} disabled={busy || !chatDraft.trim()}>
                  <Text style={styles.smallButtonText}>Send</Text>
                </Pressable>
              </View>
            </>
          ) : (
            <>
              <SectionTitle title="Your conversations" subtitle="Private chats with your mutual crew and discovery matches" />
              <View style={styles.settingsCard}>
                <Text style={styles.settingTitle}>Start a group chat</Text>
                <TextInput
                  value={groupTitle}
                  onChangeText={setGroupTitle}
                  style={[styles.input, styles.groupTitleInput]}
                  placeholder="Group name"
                  placeholderTextColor={colors.muted}
                  maxLength={100}
                />
                <View style={styles.chipWrap}>
                  {friends.map((friend) => (
                    <Pill
                      key={friend.user_id}
                      title={friend.username}
                      active={groupMembers.includes(friend.user_id)}
                      onPress={() => setGroupMembers((current) => current.includes(friend.user_id)
                        ? current.filter((id) => id !== friend.user_id)
                        : [...current, friend.user_id])}
                    />
                  ))}
                </View>
                <PrimaryButton
                  title="Create group"
                  onPress={createGroupChat}
                  disabled={busy || !groupTitle.trim() || groupMembers.length < 2}
                />
                <Text style={styles.helper}>Choose at least two people from your mutual crew.</Text>
              </View>
              {conversations.map((conversation) => (
                <View key={conversation.id} style={styles.conversationCard}>
                  <View style={styles.conversationPeople}>
                    {conversation.participants.map((participant) => (
                      <StoryAvatar
                        key={participant.id}
                        name={participant.username}
                        imageUrl={participant.profile_photo_url}
                        stories={participant.stories}
                        size={38}
                        onPress={() => openStories(participant.username, participant.stories)}
                      />
                    ))}
                  </View>
                  <Pressable style={styles.venueMain} onPress={() => openConversation(conversation)}>
                    <Text style={styles.venueName}>{conversation.title}</Text>
                    <Text style={styles.venueMeta}>
                      {conversation.last_message
                        ? `${conversation.last_message.sender}: ${conversation.last_message.body}`
                        : `${conversation.participants.length} participants · Start chatting`}
                    </Text>
                  </Pressable>
                  {conversation.unread_count > 0 && (
                    <Text style={styles.conversationUnread}>{conversation.unread_count}</Text>
                  )}
                </View>
              ))}
              {conversations.length === 0 && <Text style={styles.helper}>No conversations yet. Message a crew member or a discovery match to get started.</Text>}
            </>
          )
        )}

        {section === 'Map' && (
          <>
            <SectionTitle title="Search the map" subtitle="Find concerts, artists, events, and venues" />
            <TextInput
              value={mapSearch}
              onChangeText={setMapSearch}
              style={styles.input}
              placeholder="Search artists, concerts, events, or venues"
              placeholderTextColor={colors.muted}
              accessibilityLabel="Search map listings"
            />
            <MapPlaceSearch onSelect={setMapPlaceFocus} />
            <SectionTitle title="Venue & event map" subtitle="Tap a logo pin for tonight's vibe, event details, and ticket links" />
            <View style={styles.heatLegend}>
              {[
                { label: 'Low', color: '#38C976' },
                { label: 'Moderate', color: '#F3D43B' },
                { label: 'Busy', color: '#F28C28' },
                { label: 'High', color: '#EF4545' },
              ].map((level) => (
                <View key={level.label} style={styles.heatLegendItem}>
                  <View style={[styles.heatLegendDot, { backgroundColor: level.color }]} />
                  <Text style={styles.heatLegendText}>{level.label}</Text>
                </View>
              ))}
            </View>
            <Text style={styles.helper}>Areas appear only after at least 3 active location pins share a map cell.</Text>
            <Pressable
              style={styles.mapExpandButton}
              onPress={() => {
                setMapFullscreenSource('Map');
                setMapFullscreenOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Expand map to full screen"
            >
              <Text style={styles.mapExpandButtonText}>Expand map ⛶</Text>
            </Pressable>
            <LeafletMap
              heat={heatmap.heat}
              focusLocation={mapPlaceFocus}
              theme={mode}
              venues={mapVenues.map((venue) => ({
                ...venue,
                is_favorited: venue.listing_type === 'event'
                  ? isFavorite('event', venue.event_id || 0)
                  : isFavorite('venue', venue.id),
              }))}
              onTicketClick={(eventId) => openEventTickets(eventId)}
              onFavoriteToggle={(kind, id) => toggleFavorite(kind, id, isFavorite(kind, id))}
              onSocialLink={openSocialLink}
            />
            <SectionTitle title="Upcoming events" subtitle="Search approved events even before they go live on the map" />
            {mapEvents.map((event) => (
              <EventCard
                key={event.id}
                event={event}
                disabled={busy}
                onDetails={() => openEventDetails(event)}
                onTickets={() => openEventTickets(event.id)}
                isFavorite={isFavorite('event', event.id)}
                onFavorite={() => toggleFavorite('event', event.id, isFavorite('event', event.id))}
                isOnCalendar={calendarEvents.some((item) => item.id === event.id)}
                onCalendar={() => toggleEventCalendar(event)}
                onSocialLink={openSocialLink}
              />
            ))}
            {mapEvents.length === 0 && <Text style={styles.helper}>No approved upcoming events match that search.</Text>}
            {mapVenues.length === 0 && <Text style={styles.helper}>No mapped listings match that search.</Text>}
            <Text style={styles.mapAttribution}>Map tiles © CARTO and OpenStreetMap contributors · Activity areas are approximate and aggregated.</Text>
            {mapVenues.filter((venue) => venue.featured).length > 0 && (
              <>
                <SectionTitle title="Featured venues" subtitle="Active partner and event listings" />
                {mapVenues.filter((venue) => venue.featured).map((venue) => (
                  <View key={venue.id} style={styles.venueCard}>
                    <Text style={styles.venueName}>{venue.name}</Text>
                    <Text style={styles.venueMeta}>
                      {venue.kind} · {venue.activity_level ? `${venue.activity_level * 3}+ live check-ins` : venue.neighborhood || 'Listed on the map'}
                    </Text>
                  </View>
                ))}
              </>
            )}
            {heatmap.heat.length === 0 && heatmap.venues.length === 0 && (
              <Text style={styles.helper}>The map will light up as people check in. Individual pins are never shown on this heatmap.</Text>
            )}
          </>
        )}

        {section === 'Calendar' && (
          <>
            <SectionTitle title="Your event calendar" subtitle="Dates you have marked from upcoming events." />
            <EventMonthCalendar events={calendarEvents} />
            {calendarEvents.map((event) => (
              <EventCard
                key={event.id}
                event={event}
                disabled={busy}
                onDetails={() => openEventDetails(event)}
                onTickets={() => openEventTickets(event.id)}
                isFavorite={isFavorite('event', event.id)}
                onFavorite={() => toggleFavorite('event', event.id, isFavorite('event', event.id))}
                isOnCalendar
                onCalendar={() => toggleEventCalendar(event)}
                onSocialLink={openSocialLink}
              />
            ))}
            {calendarEvents.length === 0 && (
              <Text style={styles.helper}>No events marked yet. Open an upcoming event and tap “Add to calendar”.</Text>
            )}
          </>
        )}

        {section === 'FavoriteDetail' && (
          selectedFavorite ? (
            <>
              <Pressable style={styles.backLink} onPress={() => openSection('Favorites')}>
                <Text style={styles.textLink}>← Back to favorites</Text>
              </Pressable>
              <View style={styles.favoriteDetailCard}>
                {selectedFavorite.image_url ? (
                  <Image source={{ uri: selectedFavorite.image_url }} style={styles.favoriteDetailImage} />
                ) : null}
                <Text style={styles.heroTitle}>{selectedFavorite.name}</Text>
                <Text style={styles.venueMeta}>{selectedFavorite.subtitle}</Text>
                <Text style={styles.favoriteActivity}>
                  {selectedFavorite.fan_count} {selectedFavorite.fan_count === 1 ? 'fan' : 'fans'} following
                </Text>
                {selectedFavorite.kind === 'venue' && (
                  <View style={styles.favoriteActivityRow}>
                    <View style={styles.favoriteActivityStat}>
                      <Text style={styles.favoriteActivityValue}>
                        {selectedFavoriteVenue?.activity_level
                          ? `${selectedFavoriteVenue.activity_level * 3}+`
                          : '0'}
                      </Text>
                      <Text style={styles.favoriteActivityLabel}>active check-ins</Text>
                    </View>
                    <View style={styles.favoriteActivityStat}>
                      <Text style={styles.favoriteActivityValue}>{selectedFavoriteVenue?.crowd_level || 'Quiet'}</Text>
                      <Text style={styles.favoriteActivityLabel}>current vibe</Text>
                    </View>
                  </View>
                )}
                {!selectedFavorite.is_favorited && (
                  <Pressable
                    style={styles.smallButton}
                    onPress={() => toggleFavorite(selectedFavorite.kind, selectedFavorite.id, false)}
                    disabled={busy}
                  >
                    <Text style={styles.smallButtonText}>＋ Follow</Text>
                  </Pressable>
                )}
              </View>
              {Object.entries(selectedFavorite.social_links || {}).length > 0 && (
                <View style={styles.socialLinks}>
                  {Object.entries(selectedFavorite.social_links).map(([network, url]) => (
                    <Pressable key={network} onPress={() => openSocialLink(url)} disabled={busy}>
                      <Text style={styles.textLink}>{network}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
              <SectionTitle
                title="Activity & upcoming events"
                subtitle={selectedFavorite.kind === 'venue'
                  ? 'Live check-ins, current vibe, and future events at this place.'
                  : 'Follower activity and future events connected to this selection.'}
              />
              {selectedFavoriteEvents.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  disabled={busy}
                  onDetails={() => openEventDetails(event)}
                  onTickets={() => openEventTickets(event.id)}
                  isFavorite={isFavorite('event', event.id)}
                  onFavorite={() => toggleFavorite('event', event.id, isFavorite('event', event.id))}
                  isOnCalendar={calendarEvents.some((item) => item.id === event.id)}
                  onCalendar={() => toggleEventCalendar(event)}
                  onSocialLink={openSocialLink}
                />
              ))}
              {selectedFavoriteEvents.length === 0 && (
                <Text style={styles.helper}>No future events are listed for this selection yet. Check back for new activity.</Text>
              )}
            </>
          ) : (
            <Pressable style={styles.backLink} onPress={() => openSection('Favorites')}>
              <Text style={styles.textLink}>← Back to favorites</Text>
            </Pressable>
          )
        )}

        {section === 'Favorites' && (
          <>
            <SectionTitle title="Your favorites" subtitle="Follow places, artists, organizers, and events to see what's next." />
            <TextInput
              value={favoriteSearch}
              onChangeText={setFavoriteSearch}
              style={styles.input}
              placeholder="Search artists, venues, organizers, and events"
              placeholderTextColor={colors.muted}
              accessibilityLabel="Search artists, venues, organizers, and events to favorite"
            />
            <Text style={styles.helper}>Search and tap the heart to follow. You have {favoritesData.items.length} favorites.</Text>
            {favoriteSearch.trim().length >= 2 && (
              <>
                <SectionTitle title="Search results" subtitle="Artists, organizers, venues, and approved events" />
                {favoriteResults.map((item) => (
                  <FavoriteResultCard
                    key={`${item.kind}-${item.id}`}
                    item={item}
                    disabled={busy}
                    onOpen={() => openFavorite(item)}
                    onToggle={() => toggleFavorite(item.kind, item.id, item.is_favorited)}
                    onTickets={item.kind === 'event' ? () => openEventTickets(item.id) : undefined}
                    onSocialLink={openSocialLink}
                  />
                ))}
                {favoriteResults.length === 0 && <Text style={styles.helper}>No matching artists, venues, organizers, or events.</Text>}
              </>
            )}
            <SectionTitle title="Saved" subtitle="Tap a heart to unfollow." />
            {favoritesData.items.map((item) => (
              <FavoriteResultCard
                key={`${item.kind}-${item.id}`}
                item={item}
                disabled={busy}
                onOpen={() => openFavorite(item)}
                onToggle={() => toggleFavorite(item.kind, item.id, true)}
                onTickets={item.kind === 'event' ? () => openEventTickets(item.id) : undefined}
                onSocialLink={openSocialLink}
              />
            ))}
            {favoritesData.items.length === 0 && favoriteSearch.trim().length < 2 && (
              <Text style={styles.helper}>No favorites yet. Search for an artist, venue, or event above, or heart a spot on the map.</Text>
            )}
            <SectionTitle title="Upcoming for your favorites" subtitle="Future events from favorited venues and artists, plus events you saved." />
            {favoritesData.upcoming_events.map((event) => (
              <EventCard
                key={event.id}
                event={event}
                disabled={busy}
                onDetails={() => openEventDetails(event)}
                onTickets={() => openEventTickets(event.id)}
                isFavorite={isFavorite('event', event.id)}
                onFavorite={() => toggleFavorite('event', event.id, isFavorite('event', event.id))}
                isOnCalendar={calendarEvents.some((item) => item.id === event.id)}
                onCalendar={() => toggleEventCalendar(event)}
                onSocialLink={openSocialLink}
              />
            ))}
            {favoritesData.upcoming_events.length === 0 && (
              <Text style={styles.helper}>No upcoming events for your favorites yet. We’ll show them here when organizers publish future events.</Text>
            )}
          </>
        )}

        {section === 'Profile' && (
          <>
            <SectionTitle title="Your profile" subtitle="Personal details and what you enjoy" />
            <View style={styles.settingsCard}>
              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingTitle}>Appearance</Text>
                  <Text style={styles.settingHint}>Choose the look that feels right.</Text>
                </View>
                <View style={styles.themeOptions}>
                  {(['light', 'dark'] as const).map((theme) => (
                    <Pressable
                      key={theme}
                      style={[styles.themeOption, mode === theme && styles.themeOptionActive]}
                      onPress={() => setMode(theme)}
                      accessibilityRole="button"
                      accessibilityLabel={`${theme === 'light' ? 'Light' : 'Dark'} appearance`}
                      accessibilityState={{ selected: mode === theme }}
                    >
                      <Text style={[styles.themeOptionText, mode === theme && styles.themeOptionTextActive]}>
                        {theme === 'light' ? 'Light' : 'Dark'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              {profilePhotoUrl ? <Image source={{ uri: profilePhotoUrl }} style={styles.profilePhoto} /> : null}
              <PrimaryButton title="Upload profile photo" onPress={() => chooseImage('profile')} disabled={busy} />
              <Text style={styles.inputLabel}>First name</Text>
              <TextInput value={profileFirstName} onChangeText={setProfileFirstName} style={styles.input} placeholder="First name" placeholderTextColor={colors.muted} />
              <Text style={styles.inputLabel}>Last name</Text>
              <TextInput value={profileLastName} onChangeText={setProfileLastName} style={styles.input} placeholder="Last name" placeholderTextColor={colors.muted} />
              <Text style={styles.inputLabel}>Verified phone</Text>
              <TextInput value={dashboard.user.phone} editable={false} style={styles.input} />
              <Text style={styles.inputLabel}>Email</Text>
              <TextInput value={dashboard.user.email} editable={false} style={styles.input} />
              <Text style={styles.inputLabel}>Username · {dashboard.user.username}</Text>
              <Text style={styles.inputLabel}>Date of birth · {dashboard.user.date_of_birth || 'Not provided'}</Text>
              <Text style={styles.inputLabel}>About you</Text>
              <TextInput
                value={profileBio}
                onChangeText={setProfileBio}
                maxLength={240}
                multiline
                style={[styles.input, styles.businessInput]}
                placeholder="A short introduction"
                placeholderTextColor={colors.muted}
              />
              <Text style={styles.inputLabel}>Preferences and interests</Text>
              <TextInput
                value={profilePreferences}
                onChangeText={setProfilePreferences}
                style={[styles.input, styles.businessInput]}
                placeholder="Live music, afrobeats, mocktails"
                placeholderTextColor={colors.muted}
              />
              <Text style={styles.helper}>Separate preferences with commas. Images are stored on Cloudinary CDN.</Text>
              <Text style={styles.inputLabel}>Legal</Text>
              <View style={styles.legalLinkRow}>
                <Pressable onPress={() => setLegalDocument('terms')}>
                  <Text style={styles.textLink}>Terms of Service</Text>
                </Pressable>
                <Text style={styles.helper}> · </Text>
                <Pressable onPress={() => setLegalDocument('privacy')}>
                  <Text style={styles.textLink}>Data Privacy Notice</Text>
                </Pressable>
              </View>
              <PrimaryButton title="Save profile" onPress={saveProfile} disabled={busy} />
              <PrimaryButton title="Log out" onPress={logout} disabled={busy} />
            </View>
          </>
        )}

        {section === 'Crew' && (
          <>
            <SectionTitle title="Friends nearby" subtitle={`${friends.length} mutual friends in your circle`} />
            <View style={styles.addFriendRow}>
              <TextInput autoCapitalize="none" value={newFriend} onChangeText={setNewFriend} style={[styles.input, styles.friendInput]} placeholder="Add by username" placeholderTextColor={colors.muted} />
              <Pressable style={styles.smallButton} onPress={addFriend} disabled={busy}>
                <Text style={styles.smallButtonText}>Add</Text>
              </Pressable>
            </View>
            {friends.map((friend) => (
              <View key={friend.username} style={styles.friendCard}>
                <StoryAvatar
                  name={friend.username}
                  imageUrl={friend.profile_photo_url}
                  stories={friend.stories || []}
                  size={40}
                  onPress={() => friend.stories?.length
                    ? openStories(friend.username, friend.stories)
                    : openMemberProfile(friend.user_id)}
                />
                <Pressable style={styles.friendMeta} onPress={() => openMemberProfile(friend.user_id)}>
                  <Text style={styles.friendName}>{friend.username}</Text>
                  <Text style={styles.friendDrink}>{friend.current_drink || 'Out with the crew'}</Text>
                </Pressable>
                <Pressable style={styles.cheersButton} onPress={() => startDirectChat(friend.user_id)} disabled={busy}>
                  <Text style={styles.cheersText}>Chat</Text>
                </Pressable>
                <Pressable style={styles.cheersButton} onPress={() => sendCheers(friend)} disabled={busy}>
                  <Text style={styles.cheersText}>Cheers</Text>
                </Pressable>
                <Pressable style={[styles.trustButton, friend.trusted && styles.trustButtonOn]} onPress={() => toggleTrusted(friend)} disabled={busy}>
                  <Text style={[styles.trustText, friend.trusted && styles.trustTextOn]}>{friend.trusted ? 'Trusted' : '+ Trust'}</Text>
                </Pressable>
              </View>
            ))}
            {friends.length === 0 && <Text style={styles.helper}>Add a friend by username. Both accounts need email and phone verification first.</Text>}
          </>
        )}

        {section === 'Safety' && (
          <>
            <View style={styles.safetyCard}>
              <Text style={styles.safetyEyebrow}>YOUR SAFETY, YOUR CALL</Text>
              <Text style={styles.safetyTitle}>A way out is always one tap away.</Text>
              <Text style={styles.safetyCopy}>Tap Out shares your exact location with your trusted crew. It does not contact emergency services.</Text>
              <Pressable style={styles.tapOutButton} onPress={tapOut} disabled={busy}>
                <Text style={styles.tapOutText}>I need a safe way home</Text>
              </Pressable>
              <Pressable style={styles.homeButton} onPress={homeSafe} disabled={busy}>
                <Text style={styles.homeButtonText}>I'm home safe</Text>
              </Pressable>
            </View>

            <SectionTitle title="Location privacy" subtitle="Change or switch off at any time" />
            <View style={styles.settingsCard}>
              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingTitle}>Share my location</Text>
                  <Text style={styles.settingHint}>Turning this off immediately removes your pin.</Text>
                </View>
                <Switch value={dashboard.user.share_location} onValueChange={(value) => updateSettings({ share_location: value })} trackColor={{ false: colors.border, true: colors.lilac }} thumbColor="#FFFFFF" />
              </View>
              <Text style={styles.settingTitle}>Who can see your pin?</Text>
              <View style={styles.chipWrap}>
                {visibilityOptions.map((option) => (
                  <Pill key={option.key} title={option.label} active={dashboard.user.visibility === option.key} onPress={() => updateSettings({ visibility: option.key })} />
                ))}
              </View>
              <Text style={[styles.settingTitle, styles.expiryTitle]}>Pin auto-expiry</Text>
              <View style={styles.chipWrap}>
                {[1, 2, 4, 8].map((hours) => (
                  <Pill key={hours} title={`${hours}h`} active={dashboard.user.pin_duration_hours === hours} onPress={() => updateSettings({ pin_duration_hours: hours })} />
                ))}
              </View>
              <Text style={styles.helper}>Pins disappear when the timer runs out or you leave a checked-in venue. Public pins are fuzzed to a neighborhood.</Text>
            </View>

            <SectionTitle title="Trusted crew" subtitle={`${dashboard.user.trusted_count} people can receive your Tap Out`} />
            {friends.filter((friend) => friend.trusted).map((friend) => (
              <Text key={friend.username} style={styles.trustedName}>✓  {friend.username}</Text>
            ))}
            {dashboard.safety_alerts.map((alert) => (
              <View key={alert.id} style={styles.alertCard}>
                <View style={styles.venueMain}>
                  <Text style={styles.venueName}>Tap Out · {alert.sender}</Text>
                  <Text style={styles.venueMeta}>{alert.message}</Text>
                  {alert.latitude !== null && alert.longitude !== null && (
                    <Text style={styles.locationHint}>Shared location: {alert.latitude.toFixed(5)}, {alert.longitude.toFixed(5)}</Text>
                  )}
                </View>
                <Pressable style={styles.smallButton} onPress={() => acknowledge(alert.id)} disabled={busy}>
                  <Text style={styles.smallButtonText}>I'm here</Text>
                </Pressable>
              </View>
            ))}
          </>
        )}
        <Text style={styles.footer}>18+ only · Please drink responsibly. If someone is in immediate danger, contact your local emergency services.</Text>
      </ScrollView>
      {Platform.OS === 'ios' && (
        <ScrollView
          horizontal
          style={[styles.tabBar, { paddingBottom: Math.max(6, insets.bottom) }]}
          contentContainerStyle={styles.tabBarContent}
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {mainTabs.map((tab) => {
            const active = section === tab.section || (section === 'FavoriteDetail' && tab.section === 'Favorites');
            return (
              <Pressable
                key={tab.section}
                style={[styles.tabItem, active && styles.tabItemActive]}
                onPress={() => openSection(tab.section)}
                accessibilityRole="button"
                accessibilityLabel={tab.section}
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.tabIcon, active && styles.tabIconActive]}>{tab.icon}</Text>
                <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{tab.section}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      </KeyboardAvoidingView>
      <Modal
        visible={Platform.OS === 'android' && androidMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAndroidMenuOpen(false)}
      >
        <View style={styles.menuModalRoot}>
          <Pressable
            style={styles.menuModalBackdrop}
            onPress={() => setAndroidMenuOpen(false)}
            accessibilityLabel="Close navigation menu"
          />
          <View style={[styles.menuDrawer, { paddingTop: insets.top + 16, paddingBottom: Math.max(insets.bottom, 20) }]}>
            <View style={styles.menuDrawerHeader}>
              <View>
                <Text style={styles.sectionKicker}>KLINK!</Text>
                <Text style={styles.sectionTitle}>Navigate</Text>
              </View>
              <Pressable
                style={styles.androidMenuButton}
                onPress={() => setAndroidMenuOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="Close navigation menu"
              >
                <Text style={styles.androidMenuIcon}>×</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.menuItems} keyboardShouldPersistTaps="handled">
              {mainTabs.map((tab) => {
                const active = section === tab.section || (section === 'FavoriteDetail' && tab.section === 'Favorites');
                return (
                  <Pressable
                    key={tab.section}
                    style={[styles.menuItem, active && styles.menuItemActive]}
                    onPress={() => {
                      setAndroidMenuOpen(false);
                      openSection(tab.section);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.menuItemIcon, active && styles.tabIconActive]}>{tab.icon}</Text>
                    <Text style={[styles.menuItemLabel, active && styles.tabLabelActive]}>{tab.section}</Text>
                  </Pressable>
                );
              })}
              <Pressable
                style={[styles.menuItem, section === 'Calendar' && styles.menuItemActive]}
                onPress={() => {
                  setAndroidMenuOpen(false);
                  openSection('Calendar');
                }}
              >
                <Text style={styles.menuItemIcon}>▦</Text>
                <Text style={styles.menuItemLabel}>Calendar</Text>
                {calendarEvents.length > 0 && <Text style={styles.menuBadge}>{calendarEvents.length}</Text>}
              </Pressable>
              <Pressable
                style={[styles.menuItem, section === 'Chat' && styles.menuItemActive]}
                onPress={() => {
                  setAndroidMenuOpen(false);
                  openSection('Chat');
                }}
              >
                <Text style={styles.menuItemIcon}>✉</Text>
                <Text style={styles.menuItemLabel}>Chats</Text>
                {unreadChatCount > 0 && <Text style={styles.menuBadge}>{unreadChatCount > 99 ? '99+' : unreadChatCount}</Text>}
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal
        visible={mapFullscreenOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setMapFullscreenOpen(false)}
      >
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.mapFullscreenHeader}>
            <Text style={styles.sectionTitle}>Venue & event map</Text>
            <Pressable
              style={styles.mapExpandButton}
              onPress={() => setMapFullscreenOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close full-screen map"
            >
              <Text style={styles.mapExpandButtonText}>Close ×</Text>
            </Pressable>
          </View>
          <MapPlaceSearch onSelect={setMapPlaceFocus} />
          <LeafletMap
            fullScreen
            heat={heatmap.heat}
            focusLocation={mapPlaceFocus}
            theme={mode}
            venues={fullscreenMapVenues}
            onTicketClick={(eventId) => openEventTickets(eventId)}
            onFavoriteToggle={(kind, id) => toggleFavorite(kind, id, isFavorite(kind, id))}
            onSocialLink={openSocialLink}
          />
        </SafeAreaView>
      </Modal>
      <StoryViewer
        owner={storyOwner}
        stories={storyItems}
        index={storyIndex}
        canToggleDiscover={storyOwner === dashboard.user.username}
        onToggleDiscover={(story, enabled) => toggleStoryDiscover(story, enabled)}
        onNext={() => {
          if (storyIndex + 1 >= storyItems.length) {
            setStoryItems([]);
          } else {
            setStoryIndex((current) => current + 1);
          }
        }}
        onClose={() => setStoryItems([])}
      />
      <LegalDocumentModal document={legalDocument} onClose={() => setLegalDocument(null)} />
    </SafeAreaView>
  );
}

function SectionTitle({ title, subtitle }: { title: string; subtitle: string }) {
  const { styles } = useTheme();
  return (
    <View style={styles.sectionTitleBlock}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <Text style={styles.sectionSubtitle}>{subtitle}</Text>
    </View>
  );
}

function StoryAvatar({
  name,
  imageUrl,
  stories,
  size,
  onPress,
}: {
  name: string;
  imageUrl?: string;
  stories: OutingPhoto[];
  size: number;
  onPress: () => void;
}) {
  const { styles } = useTheme();
  const storyImage = stories.length ? stories[stories.length - 1].image_url : undefined;
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.storyAvatarRing,
        { width: size, height: size, borderRadius: size / 2 },
        stories.length > 0 && styles.storyAvatarRingActive,
      ]}
      accessibilityRole="button"
      accessibilityLabel={stories.length ? `View ${name}'s Night Out photos` : `${name}'s profile`}
    >
      {storyImage || imageUrl ? (
        <Image
          source={{ uri: storyImage || imageUrl }}
          style={{ width: size - 6, height: size - 6, borderRadius: (size - 6) / 2 }}
        />
      ) : (
        <Text style={[styles.storyAvatarInitial, { fontSize: Math.max(14, size * 0.38) }]}>
          {name.slice(0, 1).toUpperCase()}
        </Text>
      )}
    </Pressable>
  );
}

function StoryViewer({
  owner,
  stories,
  index,
  canToggleDiscover,
  onToggleDiscover,
  onNext,
  onClose,
}: {
  owner: string;
  stories: OutingPhoto[];
  index: number;
  canToggleDiscover: boolean;
  onToggleDiscover: (story: OutingPhoto, enabled: boolean) => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const { styles } = useTheme();
  const story = stories[index];
  return (
    <Modal visible={!!story} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.storyModal}>
        {story ? <Image source={{ uri: story.image_url }} style={styles.storyImage} resizeMode="contain" /> : null}
        <Pressable style={styles.storyNext} onPress={onNext} accessibilityRole="button" accessibilityLabel="Next story" />
        <View style={styles.storyModalHeader}>
          <View style={styles.storyProgressRow}>
            {stories.map((item, itemIndex) => (
              <View
                key={item.id}
                style={[styles.storyProgressTrack, itemIndex <= index && styles.storyProgressTrackActive]}
              />
            ))}
          </View>
          <Text style={styles.storyOwner}>{owner}</Text>
          {story ? <Text style={styles.storyTimestamp}>{new Date(story.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text> : null}
          {story && canToggleDiscover && (
            <View style={styles.storyDiscoverToggle}>
              <View style={styles.settingCopy}>
                <Text style={styles.storyOwner}>Use on Discover</Text>
                <Text style={styles.storyTimestamp}>Show this photo on your swipe profile</Text>
              </View>
              <Switch
                value={story.use_for_discover === true}
                onValueChange={(enabled) => onToggleDiscover(story, enabled)}
                trackColor={{ false: '#777777', true: '#A98CFF' }}
                thumbColor="#FFFFFF"
              />
            </View>
          )}
          <Pressable onPress={onClose} style={styles.storyClose} accessibilityRole="button" accessibilityLabel="Close stories">
            <Text style={styles.storyCloseText}>×</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function EventMonthCalendar({ events }: { events: EventInfo[] }) {
  const { colors, styles } = useTheme();
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDay, setSelectedDay] = useState(() => new Date().toDateString());
  const firstDay = new Date(month.getFullYear(), month.getMonth(), 1).getDay();
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array.from({ length: firstDay }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7) cells.push(null);
  const eventDates = new Set(events.map((event) => new Date(event.starts_at).toDateString()));

  function changeMonth(offset: number) {
    const nextMonth = new Date(month.getFullYear(), month.getMonth() + offset, 1);
    setMonth(nextMonth);
    setSelectedDay(nextMonth.toDateString());
  }

  return (
    <View style={styles.calendarCard}>
      <View style={styles.calendarHeader}>
        <Pressable onPress={() => changeMonth(-1)} style={styles.calendarArrow} accessibilityLabel="Previous month">
          <Text style={styles.calendarArrowText}>‹</Text>
        </Pressable>
        <Text style={styles.calendarMonth}>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</Text>
        <Pressable onPress={() => changeMonth(1)} style={styles.calendarArrow} accessibilityLabel="Next month">
          <Text style={styles.calendarArrowText}>›</Text>
        </Pressable>
      </View>
      <View style={styles.calendarGrid}>
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => (
          <Text key={`${day}-${index}`} style={styles.calendarWeekday}>{day}</Text>
        ))}
        {cells.map((day, index) => {
          const date = day ? new Date(month.getFullYear(), month.getMonth(), day).toDateString() : '';
          const hasEvent = date ? eventDates.has(date) : false;
          const selected = date === selectedDay;
          return day ? (
            <Pressable
              key={date}
              onPress={() => setSelectedDay(date)}
              style={[styles.calendarDay, selected && styles.calendarDaySelected]}
              accessibilityLabel={`${month.toLocaleDateString(undefined, { month: 'long' })} ${day}${hasEvent ? ', events scheduled' : ''}`}
            >
              <Text style={[styles.calendarDayText, selected && styles.calendarDayTextSelected]}>{day}</Text>
              {hasEvent && <View style={[styles.calendarEventDot, selected && styles.calendarEventDotSelected]} />}
            </Pressable>
          ) : <View key={`empty-${index}`} style={styles.calendarDay} />;
        })}
      </View>
      <Text style={styles.calendarSelectedDate}>
        {new Date(selectedDay).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
      </Text>
      {events.filter((event) => new Date(event.starts_at).toDateString() === selectedDay).map((event) => (
        <Text key={event.id} style={styles.calendarEventName}>
          {new Date(event.starts_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {event.title}
        </Text>
      ))}
    </View>
  );
}

function MetricCard({ title, value }: { title: string; value: number }) {
  const { styles } = useTheme();
  return (
    <View style={styles.metricCard}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricTitle}>{title}</Text>
    </View>
  );
}

function EventCard({
  event,
  disabled,
  onDetails,
  onTickets,
  isFavorite = false,
  onFavorite,
  isOnCalendar = false,
  onCalendar,
  onSocialLink,
}: {
  event: EventInfo;
  disabled: boolean;
  onDetails: () => void;
  onTickets: () => void;
  isFavorite?: boolean;
  onFavorite?: () => void;
  isOnCalendar?: boolean;
  onCalendar?: () => void;
  onSocialLink?: (url: string) => void;
}) {
  const { styles } = useTheme();
  return (
    <View style={styles.eventCard}>
      <Image source={{ uri: event.poster_url }} style={styles.eventPoster} />
      <Text style={styles.venueName}>{event.title}</Text>
      <Text style={styles.venueMeta}>{event.venue_name} · {event.neighborhood}</Text>
      <Text style={styles.venueMeta}>{new Date(event.starts_at).toLocaleString()} · {event.organizer_name}</Text>
      <Text style={styles.venueMeta}>{event.fan_count} fans</Text>
      {!!onSocialLink && Object.entries(event.organizer_social_links || {}).length > 0 && (
        <View style={styles.socialLinks}>
          {Object.entries(event.organizer_social_links).map(([network, url]) => (
            <Pressable key={network} onPress={() => onSocialLink(url)} disabled={disabled}>
              <Text style={styles.textLink}>{network}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.eventActions}>
        <Pressable style={styles.eventDetailsButton} onPress={onDetails} disabled={disabled}>
          <Text style={styles.eventDetailsText}>Details</Text>
        </Pressable>
        {!!onFavorite && (
          <Pressable style={styles.eventDetailsButton} onPress={onFavorite} disabled={disabled}>
            <Text style={styles.eventDetailsText}>{isFavorite ? '♥ Saved' : '♡ Save'}</Text>
          </Pressable>
        )}
        {!!onCalendar && (
          <Pressable style={styles.eventDetailsButton} onPress={onCalendar} disabled={disabled}>
            <Text style={styles.eventDetailsText}>{isOnCalendar ? '✓ Calendar' : '+ Calendar'}</Text>
          </Pressable>
        )}
        <Pressable style={styles.eventTicketButton} onPress={onTickets} disabled={disabled}>
          <Text style={styles.eventTicketText}>Buy tickets ↗</Text>
        </Pressable>
      </View>
    </View>
  );
}

function FavoriteResultCard({
  item,
  disabled,
  onOpen,
  onToggle,
  onTickets,
  onSocialLink,
}: {
  item: FavoriteItem;
  disabled: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onTickets?: () => void;
  onSocialLink: (url: string) => void;
}) {
  const { styles } = useTheme();
  return (
    <View style={styles.venueCard}>
      <View style={styles.venueHeader}>
        {item.image_url ? <Image source={{ uri: item.image_url }} style={styles.favoriteImage} /> : null}
        <Pressable
          style={styles.venueMain}
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={`View activity and upcoming events for ${item.name}`}
        >
          <Text style={styles.venueName}>{item.name}</Text>
          <Text style={styles.venueMeta}>{item.subtitle} · {item.fan_count} fans</Text>
          <Text style={styles.textLink}>View activity →</Text>
        </Pressable>
        <Pressable
          onPress={onToggle}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={item.is_favorited ? `Remove ${item.name} from favorites` : `Add ${item.name} to favorites`}
        >
          <Text style={styles.favoriteHeart}>{item.is_favorited ? '♥' : '♡'}</Text>
        </Pressable>
      </View>
      {Object.entries(item.social_links || {}).length > 0 && (
        <View style={styles.socialLinks}>
          {Object.entries(item.social_links).map(([network, url]) => (
            <Pressable key={network} onPress={() => onSocialLink(url)} disabled={disabled}>
              <Text style={styles.textLink}>{network}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {!!onTickets && (
        <Pressable style={styles.eventTicketButton} onPress={onTickets} disabled={disabled}>
          <Text style={styles.eventTicketText}>Buy tickets ↗</Text>
        </Pressable>
      )}
    </View>
  );
}

function Pill({ title, active, onPress }: { title: string; active: boolean; onPress: () => void }) {
  const { styles } = useTheme();
  return (
    <Pressable onPress={onPress} style={[styles.pill, active && styles.pillActive]}>
      <Text style={[styles.pillText, active && styles.pillTextActive]}>{title}</Text>
    </Pressable>
  );
}

type PlaceSearchResult = { lat: string; lon: string; name?: string; display_name: string };

function MapPlaceSearch({ onSelect }: { onSelect: (location: MapLocation) => void }) {
  const { colors, styles } = useTheme();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState(false);
  const lastSearchAt = useRef(0);
  const cache = useRef(new Map<string, PlaceSearchResult[]>());

  useEffect(() => {
    const term = query.trim();
    if (selected || term.length < 3) {
      setResults([]);
      setStatus('');
      return;
    }
    const controller = new AbortController();
    setStatus('Searching map places…');
    const delay = Math.max(1100, 1100 - (Date.now() - lastSearchAt.current));
    const timer = setTimeout(() => {
      const cached = cache.current.get(term.toLocaleLowerCase());
      if (cached) {
        setResults(cached);
        setStatus(cached.length ? '' : 'No places found. Try a nearby street, venue, or town.');
        return;
      }
      lastSearchAt.current = Date.now();
      fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=en&email=windaafricasupport%40gmail.com&q=${encodeURIComponent(term)}`,
        { headers: { Accept: 'application/json' }, signal: controller.signal },
      )
        .then(async (response) => {
          if (!response.ok) throw new Error('Place search is temporarily unavailable. Try again shortly.');
          return await response.json() as PlaceSearchResult[];
        })
        .then((places) => {
          cache.current.set(term.toLocaleLowerCase(), places);
          setResults(places);
          setStatus(places.length ? '' : 'No places found. Try a nearby street, venue, or town.');
        })
        .catch((error: unknown) => {
          if (error instanceof Error && error.name === 'AbortError') return;
          setResults([]);
          setStatus(error instanceof Error ? error.message : 'Place search is temporarily unavailable.');
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, selected]);

  return (
    <View style={styles.mapPlaceSearch}>
      <TextInput
        value={query}
        onChangeText={(value) => {
          setQuery(value);
          setSelected(false);
        }}
        style={styles.input}
        placeholder="Search any venue, place, or address"
        placeholderTextColor={colors.muted}
        accessibilityLabel="Search any venue, place, or address"
      />
      {status ? <Text style={styles.mapPlaceStatus}>{status}</Text> : null}
      {results.map((place) => (
        <Pressable
          key={`${place.lat},${place.lon},${place.display_name}`}
          style={styles.mapPlaceResult}
          onPress={() => {
            const latitude = Number(place.lat);
            const longitude = Number(place.lon);
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
              setStatus('This place has invalid map coordinates.');
              return;
            }
            onSelect({ latitude, longitude });
            setQuery(place.name || place.display_name.split(',')[0]);
            setSelected(true);
            setResults([]);
            setStatus('');
          }}
          accessibilityRole="button"
        >
          <Text style={styles.mapPlaceName}>{place.name || place.display_name.split(',')[0]}</Text>
          <Text style={styles.mapPlaceDetail}>{place.display_name}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function PrimaryButton({
  title,
  onPress,
  disabled,
  active = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  const { styles } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={[styles.primaryButton, active && styles.primaryButtonActive, disabled && styles.buttonDisabled]}
      disabled={disabled}
    >
      <Text style={[styles.primaryButtonText, active && styles.primaryButtonTextActive]}>{title}</Text>
    </Pressable>
  );
}

function ConsentCheckbox({
  label,
  checked,
  onPress,
}: {
  label: string;
  checked: boolean;
  onPress: () => void;
}) {
  const { styles } = useTheme();
  return (
    <Pressable
      style={styles.consentRow}
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
        {checked && <Text style={styles.checkboxCheck}>✓</Text>}
      </View>
      <Text style={styles.consentText}>{label}</Text>
    </Pressable>
  );
}

function LegalDocumentModal({
  document,
  onClose,
}: {
  document: 'terms' | 'privacy' | null;
  onClose: () => void;
}) {
  const { styles } = useTheme();
  const sections = document === 'terms' ? termsSections : privacySections;
  return (
    <Modal visible={document !== null} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.legalHeader}>
          <Text style={styles.sectionTitle}>{document === 'terms' ? 'Terms of Service' : 'Data Privacy Notice'}</Text>
          <Pressable onPress={onClose} accessibilityRole="button">
            <Text style={styles.textLink}>Close</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.legalContent}>
          <Text style={styles.helper}>Winda Africa Homes · Version {LEGAL_DOCUMENT_VERSION} · Effective 12 December 2026</Text>
          {sections.map((item) => (
            <View key={item.title} style={styles.legalSection}>
              <Text style={styles.settingTitle}>{item.title}</Text>
              <Text style={styles.legalBody}>{item.body}</Text>
            </View>
          ))}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  appLayout: { flex: 1 },
  screen: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24 },
  authWrap: { flex: 1 },
  authContent: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 36 },
  brandLockup: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 },
  eyebrow: { color: colors.lilac, fontSize: 10, fontWeight: '800', letterSpacing: 1.8 },
  brand: { color: colors.text, fontSize: 34, fontWeight: '900', letterSpacing: -1.5, marginTop: 5 },
  authCard: { backgroundColor: colors.surface, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 18 },
  authTabs: { flexDirection: 'row', backgroundColor: colors.background, borderRadius: 13, padding: 4, marginBottom: 18 },
  authTab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 10 },
  authTabActive: { backgroundColor: colors.surfaceLight },
  authTabText: { color: colors.muted, fontWeight: '700', fontSize: 13 },
  authTabTextActive: { color: colors.text },
  inputLabel: { color: colors.text, fontSize: 12, fontWeight: '700', marginBottom: 7, marginTop: 11 },
  input: { backgroundColor: colors.input, color: colors.text, borderRadius: 12, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 13, paddingVertical: 12, fontSize: 14 },
  primaryButton: { backgroundColor: colors.lilac, alignItems: 'center', justifyContent: 'center', borderRadius: 13, paddingVertical: 13, paddingHorizontal: 16, minHeight: 46, marginTop: 14 },
  primaryButtonText: { color: colors.onAccent, fontWeight: '900', fontSize: 13 },
  primaryButtonActive: { backgroundColor: colors.green },
  primaryButtonTextActive: { color: colors.background },
  buttonDisabled: { opacity: 0.55 },
  helper: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 12 },
  disclaimer: { color: colors.muted, fontSize: 10, lineHeight: 16, textAlign: 'center', paddingHorizontal: 12, marginTop: 22 },
  notice: { color: colors.coral, fontSize: 12, lineHeight: 18, marginTop: 12 },
  themeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  themeOptions: { flexDirection: 'row', gap: 6 },
  themeOption: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  themeOptionActive: { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
  themeOptionText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  themeOptionTextActive: { color: colors.accentText },
  spinner: { marginVertical: 10 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 19 },
  headerBrandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  androidMenuButton: { width: 42, height: 42, borderRadius: 15, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  androidMenuIcon: { color: colors.text, fontSize: 22, fontWeight: '700' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  chatShortcut: { width: 42, height: 42, borderRadius: 15, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, position: 'relative' },
  chatShortcutIcon: { color: colors.text, fontSize: 21, fontWeight: '800' },
  chatBadge: { position: 'absolute', top: -5, right: -5, minWidth: 17, height: 17, borderRadius: 9, backgroundColor: colors.coral, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderWidth: 1, borderColor: colors.background },
  chatBadgeText: { color: colors.onAccent, fontSize: 9, fontWeight: '900' },
  profile: { width: 42, height: 42, borderRadius: 15, backgroundColor: colors.lilac, alignItems: 'center', justifyContent: 'center' },
  profileText: { color: colors.onAccent, fontSize: 13, fontWeight: '900' },
  profileAvatarImage: { width: 42, height: 42, borderRadius: 15 },
  profilePhoto: { width: 112, height: 112, borderRadius: 20, alignSelf: 'center', marginVertical: 10 },
  venueImage: { width: '100%', height: 170, borderRadius: 13, marginBottom: 12 },
  galleryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  galleryImage: { width: 76, height: 76, borderRadius: 12 },
  galleryVideo: { width: 76, height: 76, borderRadius: 12, backgroundColor: colors.surfaceLight, alignItems: 'center', justifyContent: 'center' },
  searchMap: { marginTop: 12, marginBottom: 4 },
  mapPlaceSearch: { marginTop: 8, marginBottom: 6, backgroundColor: colors.surface, borderRadius: 13, borderWidth: 1, borderColor: colors.border, padding: 8 },
  mapPlaceStatus: { color: colors.muted, fontSize: 10, paddingHorizontal: 5, paddingTop: 6 },
  mapPlaceResult: { borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 5, paddingVertical: 9 },
  mapPlaceName: { color: colors.text, fontSize: 12, fontWeight: '800' },
  mapPlaceDetail: { color: colors.muted, fontSize: 10, marginTop: 3 },
  sectionNav: { flexGrow: 0, backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 4, marginBottom: 18 },
  sectionNavContent: { flexDirection: 'row', gap: 3 },
  navItem: { flexShrink: 0, minWidth: 54, alignItems: 'center', borderRadius: 10, paddingVertical: 9, paddingHorizontal: 8 },
  navItemActive: { backgroundColor: colors.surfaceLight },
  navText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  navTextActive: { color: colors.text },
  tabBar: { flexGrow: 0, maxHeight: 72, marginHorizontal: 10, marginBottom: 4, paddingTop: 6, paddingBottom: Platform.OS === 'android' ? 18 : 6, borderRadius: 22, borderWidth: 1, borderColor: colors.tabBorder, backgroundColor: colors.tabSurface, shadowColor: '#000000', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 8 },
  tabBarContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', minWidth: '100%', paddingHorizontal: 3 },
  tabItem: { width: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 15, paddingVertical: 5 },
  tabItemActive: { backgroundColor: colors.tabActive },
  tabIcon: { color: colors.muted, fontSize: 17, fontWeight: '700', lineHeight: 20 },
  tabIconActive: { color: colors.lilac },
  tabLabel: { color: colors.muted, fontSize: 8, fontWeight: '700', marginTop: 2 },
  tabLabelActive: { color: colors.text },
  menuModalRoot: { flex: 1, flexDirection: 'row', backgroundColor: 'transparent' },
  menuModalBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.58)' },
  menuDrawer: { width: '82%', maxWidth: 340, height: '100%', backgroundColor: colors.background, borderRightWidth: 1, borderColor: colors.border, paddingHorizontal: 18 },
  menuDrawerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 },
  menuItems: { gap: 7, paddingBottom: 12 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 50, borderRadius: 13, paddingHorizontal: 14, backgroundColor: colors.surface },
  menuItemActive: { backgroundColor: colors.surfaceLight },
  menuItemIcon: { width: 25, color: colors.muted, fontSize: 20, textAlign: 'center' },
  menuItemLabel: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '700' },
  menuBadge: { color: colors.onAccent, backgroundColor: colors.coral, borderRadius: 9, overflow: 'hidden', paddingHorizontal: 7, paddingVertical: 2, fontSize: 10, fontWeight: '900' },
  noticeBanner: { backgroundColor: colors.noticeSurface, borderWidth: 1, borderColor: colors.noticeBorder, borderRadius: 12, padding: 12, marginBottom: 14 },
  noticeText: { color: colors.noticeText, fontSize: 12, lineHeight: 18 },
  heroCard: { backgroundColor: colors.heroSurface, borderRadius: 24, borderWidth: 1, borderColor: colors.heroBorder, padding: 20, marginBottom: 6 },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionKicker: { color: colors.lilac, fontSize: 10, letterSpacing: 1.5, fontWeight: '800' },
  heroTitle: { color: colors.text, fontSize: 22, letterSpacing: -0.5, fontWeight: '900', marginTop: 5 },
  liveTag: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.liveSurface, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 7 },
  liveDot: { width: 6, height: 6, backgroundColor: colors.green, borderRadius: 3, marginRight: 6 },
  liveText: { color: colors.green, fontWeight: '900', fontSize: 9, letterSpacing: 1 },
  heroCopy: { color: colors.muted, fontSize: 12, marginTop: 10 },
  locationPanel: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.locationSurface, borderRadius: 15, padding: 13, marginTop: 18 },
  locationIcon: { color: colors.lilac, fontSize: 26, marginRight: 12 },
  locationCopy: { flex: 1 },
  locationTitle: { color: colors.text, fontSize: 12, fontWeight: '800' },
  locationHint: { color: colors.muted, fontSize: 10, marginTop: 4 },
  buttonRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 3 },
  outlineButton: { borderWidth: 1, borderColor: colors.border, borderRadius: 13, paddingVertical: 13, paddingHorizontal: 15, marginTop: 14, minHeight: 46, justifyContent: 'center' },
  outlineButtonText: { color: colors.text, fontSize: 11, fontWeight: '800' },
  outingButton: { alignItems: 'center', paddingVertical: 13, marginTop: 7, borderRadius: 13, borderWidth: 1, borderColor: colors.accentBorder },
  outingButtonText: { color: colors.accentText, fontSize: 12, fontWeight: '800' },
  outingButtonActive: { backgroundColor: colors.liveSurface, borderColor: colors.green },
  outingButtonTextActive: { color: colors.green },
  sectionTitleBlock: { marginTop: 24, marginBottom: 12 },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: '900', letterSpacing: -0.3 },
  sectionSubtitle: { color: colors.muted, fontSize: 11, marginTop: 4 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: { borderRadius: 99, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  pillActive: { backgroundColor: colors.accentSurface, borderColor: colors.lilac },
  pillText: { color: colors.pillText, fontSize: 11, fontWeight: '700' },
  pillTextActive: { color: colors.accentText },
  venueCard: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 10 },
  eventCard: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 10 },
  eventPoster: { width: '100%', height: 190, borderRadius: 13, marginBottom: 12, backgroundColor: colors.surfaceLight },
  eventActions: { flexDirection: 'row', gap: 5, marginTop: 12 },
  eventDetailsButton: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, borderWidth: 1, borderColor: colors.border, paddingVertical: 10, paddingHorizontal: 2 },
  eventDetailsText: { color: colors.text, fontSize: 9, fontWeight: '800' },
  eventTicketButton: { flex: 1, alignItems: 'center', borderRadius: 11, backgroundColor: colors.lilac, paddingVertical: 10 },
  eventTicketText: { color: colors.onAccent, fontSize: 11, fontWeight: '900' },
  eventApproval: { color: colors.coral, fontSize: 9, fontWeight: '900', marginTop: 8 },
  venueHeader: { flexDirection: 'row', alignItems: 'center' },
  venueIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: colors.iconSurface, alignItems: 'center', justifyContent: 'center', marginRight: 11 },
  venueIconText: { color: colors.lilac, fontSize: 17 },
  venueMain: { flex: 1 },
  venueName: { color: colors.text, fontSize: 13, fontWeight: '800' },
  venueMeta: { color: colors.muted, fontSize: 10, marginTop: 4 },
  crowdTag: { color: colors.coral, backgroundColor: colors.alertSurface, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 99, fontSize: 9, fontWeight: '800' },
  venueFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 13 },
  trend: { color: colors.muted, fontSize: 10 },
  textLink: { color: colors.lilac, fontSize: 11, fontWeight: '800' },
  favoriteHeart: { color: colors.coral, fontSize: 24, fontWeight: '900', paddingHorizontal: 5 },
  favoriteImage: { width: 48, height: 48, borderRadius: 14, marginRight: 11, backgroundColor: colors.surfaceLight },
  favoriteDetailCard: { alignItems: 'center', backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 18 },
  favoriteDetailImage: { width: 110, height: 110, borderRadius: 20, marginBottom: 9, backgroundColor: colors.surfaceLight },
  favoriteActivity: { color: colors.lilac, fontSize: 12, fontWeight: '800', marginTop: 12 },
  favoriteActivityRow: { flexDirection: 'row', alignSelf: 'stretch', gap: 9, marginTop: 14 },
  favoriteActivityStat: { flex: 1, alignItems: 'center', backgroundColor: colors.surfaceLight, borderRadius: 13, padding: 11 },
  favoriteActivityValue: { color: colors.text, fontSize: 15, fontWeight: '900', textAlign: 'center' },
  favoriteActivityLabel: { color: colors.muted, fontSize: 9, marginTop: 4, textAlign: 'center' },
  storyActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 9 },
  storyAvatarRing: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceLight, borderWidth: 2, borderColor: colors.border, overflow: 'hidden' },
  storyAvatarRingActive: { borderWidth: 3, borderColor: colors.coral },
  storyAvatarInitial: { color: colors.lilac, fontWeight: '900' },
  storyModal: { flex: 1, backgroundColor: '#08070B', alignItems: 'center', justifyContent: 'center' },
  storyImage: { width: '100%', height: '100%' },
  storyModalHeader: { position: 'absolute', top: 48, left: 18, right: 18 },
  storyProgressRow: { flexDirection: 'row', gap: 4, marginBottom: 13 },
  storyProgressTrack: { flex: 1, height: 3, borderRadius: 2, backgroundColor: '#FFFFFF66' },
  storyProgressTrackActive: { backgroundColor: '#FFFFFF' },
  storyOwner: { color: '#FFFFFF', fontSize: 14, fontWeight: '900' },
  storyTimestamp: { color: '#FFFFFFB0', fontSize: 10, marginTop: 3 },
  storyDiscoverToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, marginRight: 38, borderRadius: 12, backgroundColor: '#17151BCC', paddingHorizontal: 10, paddingVertical: 8 },
  resendEmailButton: { alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 10, marginTop: 4 },
  storyClose: { position: 'absolute', right: 0, top: 14, width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  storyCloseText: { color: '#FFFFFF', fontSize: 30, lineHeight: 34 },
  storyNext: { position: 'absolute', top: 100, bottom: 0, right: 0, width: '30%' },
  calendarCard: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 12 },
  calendarHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  calendarArrow: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.surfaceLight },
  calendarArrowText: { color: colors.lilac, fontSize: 23, lineHeight: 26 },
  calendarMonth: { color: colors.text, fontSize: 15, fontWeight: '900' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  calendarWeekday: { width: '14.285%', color: colors.muted, textAlign: 'center', fontSize: 10, fontWeight: '800', paddingVertical: 7 },
  calendarDay: { width: '13.8%', height: 40, marginBottom: 3, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  calendarDaySelected: { backgroundColor: colors.accentSurface },
  calendarDayText: { color: colors.text, fontSize: 11 },
  calendarDayTextSelected: { color: colors.accentText, fontWeight: '900' },
  calendarEventDot: { position: 'absolute', bottom: 4, width: 4, height: 4, borderRadius: 2, backgroundColor: colors.coral },
  calendarEventDotSelected: { backgroundColor: colors.lilac },
  calendarSelectedDate: { color: colors.lilac, fontSize: 11, fontWeight: '900', marginTop: 8 },
  calendarEventName: { color: colors.text, fontSize: 10, lineHeight: 16, marginTop: 5 },
  socialLinks: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 },
  legalLinkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 7 },
  consentRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1, borderColor: colors.muted, marginRight: 9, alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: colors.lilac, borderColor: colors.lilac },
  checkboxCheck: { color: colors.onAccent, fontSize: 13, fontWeight: '900' },
  consentText: { flex: 1, color: colors.text, fontSize: 12, lineHeight: 18 },
  legalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 18, borderBottomWidth: 1, borderBottomColor: colors.border },
  legalContent: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40 },
  legalSection: { marginTop: 20 },
  legalBody: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 7 },
  partnerBox: { backgroundColor: colors.subtleSurface, borderWidth: 1, borderColor: colors.border, borderRadius: 13, marginTop: 13, padding: 12 },
  partnerLabel: { color: colors.green, fontSize: 9, letterSpacing: 1.2, fontWeight: '900' },
  partnerOffer: { color: colors.text, fontSize: 11, lineHeight: 16, marginTop: 5 },
  partnerButton: { alignSelf: 'flex-start', marginTop: 9 },
  partnerButtonText: { color: colors.green, fontWeight: '800', fontSize: 10 },
  outingCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 9 },
  smallButton: { backgroundColor: colors.accentSurface, borderRadius: 10, paddingHorizontal: 13, paddingVertical: 8 },
  smallButtonText: { color: colors.accentText, fontSize: 10, fontWeight: '800' },
  memberTag: { color: colors.green, fontSize: 9, fontWeight: '900', letterSpacing: 0.5 },
  addFriendRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 12 },
  friendInput: { flex: 1 },
  friendCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 9 },
  memberProfileCard: { alignItems: 'center', backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 18 },
  memberAvatar: { width: 92, height: 92, borderRadius: 32, backgroundColor: colors.surfaceLight },
  memberAvatarPlaceholder: { width: 92, height: 92, borderRadius: 32, backgroundColor: colors.memberAvatarSurface, alignItems: 'center', justifyContent: 'center' },
  memberAvatarText: { color: colors.lilac, fontSize: 36, fontWeight: '900' },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 10 },
  memberPhoto: { width: 96, height: 96, borderRadius: 14, backgroundColor: colors.surfaceLight },
  backLink: { alignSelf: 'flex-start', paddingVertical: 8 },
  chatHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  conversationPeople: { flexDirection: 'row', alignItems: 'center', gap: 5, marginRight: 9, maxWidth: 130 },
  chatHeaderTitle: { flex: 1, alignItems: 'flex-end' },
  chatMessages: { minHeight: 180, maxHeight: 480, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 10 },
  chatBubble: { maxWidth: '85%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14, marginVertical: 4 },
  chatBubbleOwn: { alignSelf: 'flex-end', backgroundColor: colors.accentSurface },
  chatBubbleOther: { alignSelf: 'flex-start', backgroundColor: colors.surfaceLight },
  chatSender: { color: colors.lilac, fontSize: 10, fontWeight: '800', marginBottom: 4 },
  chatBody: { color: colors.text, fontSize: 13, lineHeight: 18 },
  chatTime: { color: colors.muted, fontSize: 9, textAlign: 'right', marginTop: 4 },
  chatComposer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 10 },
  chatInput: { flex: 1, minHeight: 44, maxHeight: 120 },
  groupTitleInput: { marginTop: 10, marginBottom: 12 },
  conversationCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 9 },
  conversationUnread: { minWidth: 24, overflow: 'hidden', textAlign: 'center', color: colors.onAccent, backgroundColor: colors.lilac, borderRadius: 12, paddingHorizontal: 7, paddingVertical: 4, fontSize: 10, fontWeight: '900' },
  checkinCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 15, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 8 },
  checkinMarker: { width: 35, height: 35, borderRadius: 12, backgroundColor: colors.iconSurface, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  checkinMarkerText: { color: colors.lilac, fontSize: 20 },
  checkinLive: { color: colors.green, fontWeight: '900', fontSize: 8, letterSpacing: 0.8 },
  friendAvatar: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  friendInitial: { color: colors.onAccent, fontWeight: '900', fontSize: 15 },
  friendMeta: { flex: 1, paddingLeft: 11 },
  friendName: { color: colors.text, fontSize: 12, fontWeight: '800' },
  friendDrink: { color: colors.muted, fontSize: 10, marginTop: 3 },
  cheersButton: { backgroundColor: colors.noticeSurface, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, marginRight: 6 },
  cheersText: { color: colors.noticeText, fontSize: 9, fontWeight: '800' },
  trustButton: { borderColor: colors.border, borderWidth: 1, borderRadius: 9, paddingHorizontal: 8, paddingVertical: 7 },
  trustButtonOn: { borderColor: colors.trustBorder, backgroundColor: colors.trustSurface },
  trustText: { color: colors.muted, fontSize: 8, fontWeight: '800' },
  trustTextOn: { color: colors.green },
  safetyCard: { backgroundColor: colors.safetySurface, borderRadius: 22, borderWidth: 1, borderColor: colors.safetyBorder, padding: 18 },
  safetyEyebrow: { color: colors.safetyAccent, fontSize: 9, letterSpacing: 1.4, fontWeight: '900' },
  safetyTitle: { color: colors.text, fontSize: 20, fontWeight: '900', lineHeight: 27, marginTop: 9 },
  safetyCopy: { color: colors.safetyCopy, fontSize: 11, lineHeight: 17, marginTop: 8 },
  tapOutButton: { backgroundColor: colors.coral, alignItems: 'center', borderRadius: 13, padding: 14, marginTop: 17 },
  tapOutText: { color: colors.onAccent, fontWeight: '900', fontSize: 12 },
  homeButton: { alignItems: 'center', padding: 13, marginTop: 4 },
  homeButtonText: { color: colors.safetyMuted, fontSize: 11, fontWeight: '800' },
  settingsCard: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 15 },
  settingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 14, marginBottom: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
  settingCopy: { flex: 1, paddingRight: 8 },
  settingTitle: { color: colors.text, fontSize: 12, fontWeight: '800' },
  settingHint: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 4 },
  expiryTitle: { marginTop: 20, marginBottom: 10 },
  trustedName: { color: colors.green, backgroundColor: colors.subtleSurface, borderRadius: 11, padding: 11, marginBottom: 7, fontSize: 11, fontWeight: '700' },
  alertCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.alertSurface, borderRadius: 14, borderWidth: 1, borderColor: colors.alertBorder, padding: 13, marginTop: 10 },
  footer: { color: colors.footer, textAlign: 'center', fontSize: 9, lineHeight: 15, marginTop: 30, paddingHorizontal: 8 },
  businessStatus: { backgroundColor: colors.heroSurface, borderRadius: 18, borderWidth: 1, borderColor: colors.heroBorder, padding: 17, marginBottom: 13 },
  metricRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  metricCard: { flex: 1, backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 12 },
  metricValue: { color: colors.lilac, fontSize: 20, fontWeight: '900' },
  metricTitle: { color: colors.muted, fontSize: 9, marginTop: 4 },
  businessInput: { marginTop: 10 },
  coordinateInput: { flex: 1, minWidth: 100 },
  discoveryCard: { alignItems: 'center', backgroundColor: colors.heroSurface, borderRadius: 22, borderWidth: 1, borderColor: colors.heroBorder, padding: 20 },
  discoverPhotoPager: { width: 240, height: 245, marginTop: 16 },
  discoveryPhotoCount: { color: colors.muted, fontSize: 10, marginTop: 6 },
  discoveryAvatar: { width: 76, height: 76, borderRadius: 27, backgroundColor: colors.discoveryAvatar, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  discoveryAvatarText: { color: colors.onAccent, fontWeight: '900', fontSize: 30 },
  discoveryName: { color: colors.text, fontSize: 21, fontWeight: '900' },
  discoveryPhoto: { width: 230, height: 245, borderRadius: 18, marginHorizontal: 5, backgroundColor: colors.surfaceLight },
  discoveryDistance: { color: colors.lilac, fontSize: 11, marginTop: 5 },
  discoveryVenue: { color: colors.green, fontSize: 11, marginTop: 10 },
  discoveryBio: { color: colors.text, fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 14 },
  discoveryDrink: { color: colors.muted, fontSize: 11, marginTop: 10 },
  swipeRow: { flexDirection: 'row', gap: 12, marginTop: 20 },
  passButton: { backgroundColor: colors.negativeSurface, borderWidth: 1, borderColor: colors.negativeBorder, borderRadius: 14, paddingVertical: 13, paddingHorizontal: 26 },
  passText: { color: colors.negativeText, fontWeight: '900' },
  likeButton: { backgroundColor: colors.lilac, borderRadius: 14, paddingVertical: 13, paddingHorizontal: 26 },
  likeText: { color: colors.onAccent, fontWeight: '900' },
  blockLink: { marginTop: 15, padding: 6 },
  blockLinkText: { color: colors.muted, fontSize: 10, textDecorationLine: 'underline' },
  heatLegend: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 2 },
  heatLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  heatLegendDot: { width: 9, height: 9, borderRadius: 5 },
  heatLegendText: { color: colors.muted, fontSize: 9, fontWeight: '700' },
  mapAttribution: { color: colors.muted, fontSize: 9, lineHeight: 15, marginTop: 9 },
  mapExpandButton: { alignSelf: 'flex-end', backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9 },
  mapExpandButtonText: { color: colors.text, fontSize: 11, fontWeight: '800' },
  mapFullscreenHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 },
  });
}
