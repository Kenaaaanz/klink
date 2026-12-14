export type HeatPoint = { latitude: number; longitude: number; activity_level: number };
export type HeatVenue = {
  id: number;
  name: string;
  kind: string;
  neighborhood?: string;
  address?: string;
  description?: string;
  latitude: number;
  longitude: number;
  featured: boolean;
  activity_level: number;
  image_url?: string;
  logo_url?: string;
  crowd_level?: string;
  listing_type?: 'venue' | 'event';
  event_id?: number;
  event_title?: string;
  event_description?: string;
  event_starts_at?: string;
  poster_url?: string;
  ticket_url?: string;
  organizer_name?: string;
  organizer_social_links?: Record<string, string>;
  social_links?: Record<string, string>;
  is_favorited?: boolean;
};

export type MapLocation = { latitude: number; longitude: number };

declare const process: { env: { EXPO_PUBLIC_CARTO_API_KEY?: string } };

function safeJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function createLeafletDocument(
  heat: HeatPoint[],
  venues: HeatVenue[],
  options: {
    selectable?: boolean;
    selectedLocation?: MapLocation | null;
    focusLocation?: MapLocation | null;
    theme?: 'light' | 'dark';
  } = {},
) {
  const heatData = safeJson(heat.map((point) => [
    point.latitude,
    point.longitude,
    point.activity_level / 5,
  ]));
  const venueData = safeJson(venues);
  const selectable = safeJson(options.selectable === true);
  const selectedLocation = safeJson(options.selectedLocation ?? null);
  const focusLocation = safeJson(options.focusLocation ?? null);
  const cartoApiKey = process.env.EXPO_PUBLIC_CARTO_API_KEY?.trim() ?? '';
  const cartoTileUrl = safeJson(
    `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=${encodeURIComponent(cartoApiKey)}`,
  );
  const hasCartoApiKey = safeJson(cartoApiKey.length > 0);
  const mapTheme = options.theme === 'light'
    ? {
        background: '#F7F4FC',
        surface: '#FFFFFF',
        text: '#241C30',
        muted: '#6E647B',
        border: '#DDD4E9',
        pin: '#FFFFFF',
        accent: '#7042B8',
        input: '#FFFFFF',
        warning: '#F9ECE0',
        warningText: '#70411A',
      }
    : {
        background: '#11151B',
        surface: '#20252D',
        text: '#F5F7FA',
        muted: '#C0C8D2',
        border: '#39414C',
        pin: '#252C35',
        accent: '#A98CFF',
        input: '#11151B',
        warning: '#592F22',
        warningText: '#FFFFFF',
      };
  return `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>
:root{--map-bg:${mapTheme.background};--map-surface:${mapTheme.surface};--map-text:${mapTheme.text};--map-muted:${mapTheme.muted};--map-border:${mapTheme.border};--map-pin:${mapTheme.pin};--map-accent:${mapTheme.accent};--map-input:${mapTheme.input};--map-warning:${mapTheme.warning};--map-warning-text:${mapTheme.warningText}}
html,body,#map{height:100%;margin:0;background:var(--map-bg)}
.leaflet-container{background:var(--map-bg);font:13px system-ui,-apple-system,Segoe UI,sans-serif}
.leaflet-control-attribution{font-size:9px}
.leaflet-popup-content-wrapper,.leaflet-popup-tip{background:var(--map-surface);color:var(--map-text)}
.leaflet-popup-content-wrapper{border:1px solid var(--map-border);border-radius:14px}
.leaflet-popup-content{margin:12px;width:220px!important}
.pin{width:42px;height:42px;border:3px solid var(--map-muted);border-radius:50%;background:var(--map-pin);box-shadow:0 3px 12px #0009;overflow:hidden;display:flex;align-items:center;justify-content:center}
.pin img{width:100%;height:100%;object-fit:cover}
.pin span{font-size:16px;font-weight:800;color:var(--map-text)}
.pin.event{border-color:#a98cff}
.pin.Poppin{border-color:#ff8e72}.pin.Packed{border-color:#ff6262}.pin.Chill{border-color:#55d6be}
.popup-title{font-size:15px;font-weight:800;margin-bottom:4px}
.popup-meta{font-size:11px;color:var(--map-muted);margin-bottom:6px;line-height:1.45}
.popup-status{display:inline-block;border-radius:99px;background:var(--map-bg);padding:4px 8px;font-size:10px;font-weight:700;margin:3px 0 7px}
.popup-event{border-top:1px solid var(--map-border);margin-top:8px;padding-top:8px}
.popup-button{width:100%;border:0;border-radius:9px;padding:9px;background:var(--map-accent);color:var(--map-surface);font-weight:800;margin-top:8px}
.legend,.picker{font:11px system-ui;color:var(--map-text);background:var(--map-surface);border:1px solid var(--map-border);border-radius:11px;padding:8px 10px}
.legend strong{display:block;margin-bottom:3px}.picker{padding:8px 10px}
.map-config-warning{position:absolute;z-index:1000;top:10px;left:10px;right:10px;padding:9px 12px;border-radius:10px;background:var(--map-warning);color:var(--map-warning-text);font:12px system-ui;text-align:center}
</style></head>
<body><div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
const heat=${heatData}, venues=${venueData}, selectable=${selectable}, selected=${selectedLocation};
const focusLocation=${focusLocation};
const hasCartoApiKey=${hasCartoApiKey};
const map=L.map('map',{zoomControl:false}).setView([-1.286389,36.817223],12);
L.control.zoom({position:'topright'}).addTo(map);
L.tileLayer(${cartoTileUrl},{
  maxZoom:20,
  attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://carto.com/attributions">CARTO</a>'
}).addTo(map);
if(!hasCartoApiKey){
  const warning=document.createElement('div');
  warning.className='map-config-warning';
  warning.textContent='Map tiles require EXPO_PUBLIC_CARTO_API_KEY. Configure it and restart Expo.';
  document.body.appendChild(warning);
}
function sendToApp(data){
  if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify(data));}
  else if(window.parent!==window){window.parent.postMessage(data,'*');}
}
function setText(node,value){node.textContent=value||'';return node;}
function validImage(value){
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)?url.href:'';}catch(_){return '';}
}
heat.forEach(function(point){
  const level=point[2], radius=240+level*115;
  const color=level<=.2?'#38C976':level<=.4?'#F3D43B':level<=.6?'#F28C28':'#EF4545';
  L.circle([point[0],point[1]],{
    radius:radius,color:color,weight:1.5,opacity:.7,fillColor:color,
    fillOpacity:.16+level*.12,interactive:false
  }).addTo(map);
});
function popupFor(item){
  const box=document.createElement('div');
  const title=setText(document.createElement('div'),item.name);
  title.className='popup-title';box.appendChild(title);
  const meta=setText(document.createElement('div'),
    [item.kind,item.neighborhood,item.address].filter(Boolean).join(' · '));
  meta.className='popup-meta';box.appendChild(meta);
  if(item.crowd_level){
    const status=setText(document.createElement('span'),'Tonight: '+item.crowd_level);
    status.className='popup-status';box.appendChild(status);
  }
  if(item.description){
    const description=setText(document.createElement('div'),item.description);
    description.className='popup-meta';box.appendChild(description);
  }
  if(item.event_title){
    const event=document.createElement('div');event.className='popup-event';
    const eventTitle=setText(document.createElement('div'),item.event_title);
    eventTitle.className='popup-title';event.appendChild(eventTitle);
    if(item.organizer_name){
      const organizer=setText(document.createElement('div'),'By '+item.organizer_name);
      organizer.className='popup-meta';event.appendChild(organizer);
    }
    if(item.event_starts_at){
      const time=setText(document.createElement('div'),new Date(item.event_starts_at).toLocaleString());
      time.className='popup-meta';event.appendChild(time);
    }
    if(item.event_description){
      const details=setText(document.createElement('div'),item.event_description);
      details.className='popup-meta';event.appendChild(details);
    }
    if(item.event_id&&item.ticket_url){
      const button=setText(document.createElement('button'),'Get tickets ↗');
      button.className='popup-button';button.type='button';
      button.addEventListener('click',function(){
        sendToApp({type:'ticket-click',eventId:item.event_id});
      });
      event.appendChild(button);
    }
    box.appendChild(event);
  }
  const socialLinks=item.social_links||item.organizer_social_links||{};
  Object.keys(socialLinks).forEach(function(network){
    const link=document.createElement('button');
    link.className='popup-button';
    link.type='button';
    setText(link,network);
    link.addEventListener('click',function(){
      sendToApp({type:'social-click',url:socialLinks[network]});
    });
    box.appendChild(link);
  });
  const favoriteKind=item.listing_type==='event'?'event':'venue';
  const favoriteId=favoriteKind==='event'?item.event_id:item.id;
  if(Number.isInteger(favoriteId)&&favoriteId>0){
    const favorite=setText(document.createElement('button'),item.is_favorited?'♥ Saved':'♡ Favorite');
    favorite.className='popup-button';
    favorite.type='button';
    favorite.setAttribute('aria-label',item.is_favorited?'Remove from favorites':'Add to favorites');
    favorite.addEventListener('click',function(){
      sendToApp({type:'favorite-toggle',kind:favoriteKind,id:favoriteId});
    });
    box.appendChild(favorite);
  }
  return box;
}
venues.forEach(function(venue){
  const image=validImage(venue.logo_url)||validImage(venue.image_url);
  const pin=document.createElement('div');
  pin.className='pin '+(venue.listing_type==='event'?'event ':'')+(venue.crowd_level||'');
  if(image){
    const photo=document.createElement('img');photo.src=image;photo.alt='';
    pin.appendChild(photo);
  }else{
    const initial=setText(document.createElement('span'),(venue.name||'?').slice(0,1).toUpperCase());
    pin.appendChild(initial);
  }
  const marker=L.marker([venue.latitude,venue.longitude],{
    icon:L.divIcon({className:'',html:pin.outerHTML,iconSize:[42,42],iconAnchor:[21,21],popupAnchor:[0,-20]})
  }).addTo(map);
  marker.bindPopup(popupFor(venue));
});
let selectedMarker=null;
function setSelection(latitude,longitude,notify){
  if(selectedMarker){map.removeLayer(selectedMarker);}
  selectedMarker=L.marker([latitude,longitude]).addTo(map);
  selectedMarker.bindTooltip('Selected location');
  if(notify){sendToApp({type:'location-selected',latitude:latitude,longitude:longitude});}
}
if(selected){setSelection(selected.latitude,selected.longitude,false);}
if(selectable){
  map.on('click',function(event){setSelection(event.latlng.lat,event.latlng.lng,true);});
  const picker=L.control({position:'topright'});
  picker.onAdd=function(){
    const box=L.DomUtil.create('div','picker');
    box.textContent='Tap to set a location';
    return box;
  };
  picker.addTo(map);
}
const points=heat.map(function(point){return [point[0],point[1]];})
  .concat(venues.map(function(venue){return [venue.latitude,venue.longitude];}));
if(points.length>0){map.fitBounds(points,{padding:[28,28],maxZoom:14});}
if(focusLocation){
  map.setView([focusLocation.latitude,focusLocation.longitude],16);
  L.marker([focusLocation.latitude,focusLocation.longitude]).addTo(map);
}
const legend=L.control({position:'bottomleft'});
legend.onAdd=function(){
  const box=L.DomUtil.create('div','legend');
  const title=L.DomUtil.create('strong','',box);title.textContent='Area activity';
  const detail=document.createElement('span');detail.textContent='Anonymous areas · 3+ active pins';
  box.appendChild(detail);return box;
};
legend.addTo(map);
</script></body></html>`;
}
