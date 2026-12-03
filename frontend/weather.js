/* Farm Voice Season & Weather — Open-Meteo (non-commercial free endpoint) */
(async () => {
  'use strict';
  await (window.FarmVoiceAuth?.ready || Promise.resolve());
  const $ = id => document.getElementById(id);
  const LOCATION_KEY = 'farmvoice_weather_location_v1';
  const CACHE_KEY = 'farmvoice_weather_cache_v1';
  const SOIL_KEY = 'farmvoice_weather_soil_history_v1';
  const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
  const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
  const accountStorageKey = key => window.FarmVoiceAuth?.storageKey(key) || `farmvoice:account:unassigned:${key}`;
  const state = {
    location: readJson(LOCATION_KEY, null), weather: null, fetchedAt: null,
    farmContext: { cropRecords: [], sensorRows: [] }, lastSoilContextStamp: '', busy: false, started: false,
    map: null, marker: null, accuracyCircle: null, mapReady: false
  };

  function readJson(key, fallback) {
    try { const value = JSON.parse(localStorage.getItem(accountStorageKey(key)) || 'null'); return value == null ? fallback : value; }
    catch (_) { return fallback; }
  }
  function writeJson(key, value) { try { localStorage.setItem(accountStorageKey(key), JSON.stringify(value)); window.FarmVoiceApp?.syncAccountData?.(); } catch (_) {} }
  function text(id, value) { const el = $(id); if (el) el.textContent = value; }
  function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
  function number(value, decimals = 0) { const n = Number(value); return Number.isFinite(n) ? n.toFixed(decimals) : '—'; }
  function status(message, kind = '') {
    const el = $('weatherStatus'); if (!el) return;
    el.className = `weather-status ${kind}`; text('weatherStatusText', message);
  }
  function setBusy(busy) {
    state.busy = busy;
    ['weatherSearchButton','weatherUseLocation','weatherRefresh'].forEach(id => { const el = $(id); if (el) el.disabled = busy; });
  }
  function weatherSymbol(code, isDay = 1) {
    const n = Number(code);
    if (n === 0) return isDay === 0 ? '🌙' : '☀️';
    if ([1,2].includes(n)) return isDay === 0 ? '🌙' : '🌤️';
    if (n === 3) return '☁️';
    if ([45,48].includes(n)) return '🌫️';
    if ([51,53,55,56,57].includes(n)) return '🌦️';
    if ([61,63,65,66,67,80,81,82].includes(n)) return '🌧️';
    if ([71,73,75,77,85,86].includes(n)) return '🌨️';
    if ([95,96,99].includes(n)) return '⛈️';
    return '🌡️';
  }
  function weatherLabel(code) {
    const labels = {
      0:'Clear sky',1:'Mainly clear',2:'Partly cloudy',3:'Overcast',45:'Fog',48:'Depositing rime fog',
      51:'Light drizzle',53:'Drizzle',55:'Dense drizzle',56:'Freezing drizzle',57:'Dense freezing drizzle',
      61:'Slight rain',63:'Moderate rain',65:'Heavy rain',66:'Freezing rain',67:'Heavy freezing rain',
      71:'Slight snow',73:'Moderate snow',75:'Heavy snow',77:'Snow grains',80:'Rain showers',81:'Moderate showers',82:'Violent showers',
      85:'Snow showers',86:'Heavy snow showers',95:'Thunderstorm',96:'Thunderstorm with hail',99:'Heavy thunderstorm with hail'
    };
    return labels[Number(code)] || 'Weather conditions';
  }
  function getSeason(month, countryCode, year = new Date().getFullYear()) {
    if (countryCode !== 'IN') return { label: 'Local season', yearLabel: String(year), explanation: 'Crop timing varies by region. Use your local extension calendar before choosing a planting date.' };
    if ([10,11,12,1,2].includes(month)) return { label: 'Rabi · Winter', yearLabel: indianAgYear(month, year), explanation: 'Cool-season crop window. Rabi calendars commonly include wheat, barley, chickpea, mustard and peas; exact windows and varieties are state-specific.' };
    if (month === 3) return { label: 'Rabi → Zaid transition', yearLabel: indianAgYear(month, year), explanation: 'Rabi harvest and short-duration summer crop planning overlap in many regions.' };
    if ([4,5].includes(month)) return { label: 'Zaid · Summer', yearLabel: indianAgYear(month, year), explanation: 'Short-duration irrigated summer crops are common in suitable areas; heat and reliable irrigation matter.' };
    if (month === 6) return { label: 'Kharif preparation', yearLabel: indianAgYear(month, year), explanation: 'Prepare for the monsoon crop season; use local rainfall onset and field drainage to time sowing.' };
    if ([7,8,9].includes(month)) return { label: 'Kharif · Monsoon', yearLabel: indianAgYear(month, year), explanation: 'Monsoon-season crop window. Crop choice depends strongly on rainfall, drainage, irrigation access and district calendar.' };
    return { label: 'Kharif → Rabi transition', yearLabel: indianAgYear(month, year), explanation: 'Plan the next cool-season crop using local sowing windows and field moisture.' };
  }
  function indianAgYear(month, year = new Date().getFullYear()) {
    // The agricultural year in India is conventionally July–June.
    return month >= 7 ? `${year}–${year + 1}` : `${year - 1}–${year}`;
  }
  function localDateParts(data) {
    const raw = data?.current?.time || data?.daily?.time?.[0] || new Date().toISOString();
    const match = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/);
    if (!match) return { year: new Date().getFullYear(), month: new Date().getMonth() + 1, date: new Date().toLocaleDateString(), time: new Date().toLocaleTimeString() };
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    return { year, month, day, date: date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), monthName: date.toLocaleDateString(undefined, { month: 'long' }), time: match[4] || '—' };
  }
  function setLocation(location) {
    state.location = { ...location, source: location.source || 'search' };
    location = state.location;
    writeJson(LOCATION_KEY, location);
    text('weatherLocationLabel', [location.name, location.admin1, location.country].filter(Boolean).join(', '));
    const input = $('weatherLocationInput'); if (input && location.source !== 'gps') input.value = [location.name, location.admin1, location.country].filter(Boolean).join(', ');
    updateLocationMap();
  }

  function mapPlaceholder(message) {
    const host = $('weatherMiniMap');
    if (host && !state.map) host.innerHTML = `<div class="weather-map-placeholder"><span class="weather-map-placeholder-icon">⌖</span><b>${escapeHtml(message)}</b><small>Map tiles need an internet connection. Location and weather details remain available.</small></div>`;
  }

  function initMiniMap() {
    const host = $('weatherMiniMap');
    if (!host) return false;
    if (!state.location) return false;
    if (!window.L) { mapPlaceholder('Map library is unavailable'); return false; }
    if (state.map) { setTimeout(() => state.map && state.map.invalidateSize(), 120); return true; }
    try {
      host.innerHTML = '';
      const initialLat = Number(state.location.latitude), initialLon = Number(state.location.longitude);
      const initialPoint = Number.isFinite(initialLat) && Number.isFinite(initialLon) ? [initialLat, initialLon] : [20.5937, 78.9629];
      const initialZoom = state.location.source === 'gps' ? 16 : 12;
      state.map = L.map(host, { zoomControl: true, scrollWheelZoom: false, attributionControl: true, preferCanvas: true }).setView(initialPoint, initialZoom);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
      }).addTo(state.map);
      state.mapReady = true;
      return true;
    } catch (error) {
      state.map = null; state.mapReady = false;
      mapPlaceholder('Map could not be initialized');
      return false;
    }
  }

  function updateLocationMap() {
    const location = state.location;
    if (!location || !Number.isFinite(Number(location.latitude)) || !Number.isFinite(Number(location.longitude))) return;
    const lat = Number(location.latitude), lon = Number(location.longitude);
    const gps = location.source === 'gps';
    const coordinates = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    text('weatherMapCoordinates', coordinates);
    text('weatherMapAccuracy', gps && Number.isFinite(Number(location.accuracy)) ? `±${Math.max(1, Math.round(Number(location.accuracy)))} m` : 'Place estimate');
    text('weatherMapTimeZone', state.weather?.timezone || location.timezone || 'Auto');
    text('weatherMapSourceText', gps ? 'Device GPS' : 'Place search');
    const sourceChip = $('weatherLocationSource');
    if (sourceChip) { sourceChip.className = `weather-location-chip ${gps ? 'gps' : 'search'}`; const label = sourceChip.querySelector('span'); if (label) label.textContent = gps ? 'PRECISE GPS FIX' : 'SELECTED MAP POINT'; }
    const link = $('weatherOpenMap');
    if (link) { const zoom = gps ? 16 : 12; link.href = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lon)}#map=${zoom}/${lat}/${lon}`; }
    if (!state.map && !initMiniMap()) return;
    if (!state.map) return;
    const point = [lat, lon];
    state.map.setView(point, gps ? 16 : 12, { animate: true, duration: 1.1 });
    if (!state.marker) {
      const pin = L.divIcon({ className: 'fv-map-pin', html: '<span class="fv-map-pin-halo"></span><span class="fv-map-pin-core"><span></span></span>', iconSize: [38, 38], iconAnchor: [19, 19] });
      state.marker = L.marker(point, { icon: pin, keyboard: true, title: gps ? 'Precise device GPS location' : 'Selected place' }).addTo(state.map);
    } else {
      state.marker.setLatLng(point);
      if (state.marker.options) state.marker.options.title = gps ? 'Precise device GPS location' : 'Selected place';
    }
    state.marker.bindTooltip(gps ? 'Your device location' : 'Selected farm location', { direction: 'top', offset: [0, -18] });
    const accuracy = Math.min(10000, Number(location.accuracy));
    if (gps && Number.isFinite(accuracy) && accuracy > 0) {
      if (state.accuracyCircle) {
        state.accuracyCircle.setLatLng(point);
        state.accuracyCircle.setRadius(accuracy);
      } else {
        state.accuracyCircle = L.circle(point, { radius: accuracy, color: '#5b9b75', weight: 1.5, opacity: .85, fillColor: '#8fd2a1', fillOpacity: .14, className: 'fv-gps-accuracy' }).addTo(state.map);
      }
    } else if (state.accuracyCircle) {
      state.map.removeLayer(state.accuracyCircle); state.accuracyCircle = null;
    }
    setTimeout(() => state.map && state.map.invalidateSize(), 140);
  }

  function applyWeatherTheme(current) {
    const page = $('page-weather');
    if (!page) return;
    const code = Number(current?.weather_code);
    const day = Number(current?.is_day) === 1;
    let condition = 'clear';
    if ([95,96,99].includes(code)) condition = 'storm';
    else if ([71,73,75,77,85,86].includes(code)) condition = 'snow';
    else if ([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(code)) condition = 'rain';
    else if ([45,48].includes(code)) condition = 'fog';
    else if ([2,3].includes(code)) condition = 'cloudy';
    page.dataset.weatherTheme = `${condition}-${day ? 'day' : 'night'}`;
    text('weatherDayNight', day ? 'Daylight' : 'Night');
    text('weatherMapConditionIcon', weatherSymbol(code, current?.is_day));
    text('weatherMapCondition', weatherLabel(code));
    const time = String(current?.time || '').slice(11,16);
    text('weatherMapLocalTime', time || '—');
  }
  async function fetchJson(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Weather service returned HTTP ${response.status}.`);
      const data = await response.json();
      if (data?.error) throw new Error(data.reason || 'Weather service rejected the request.');
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Weather request timed out. Check your internet connection and retry.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function searchLocation() {
    const query = $('weatherLocationInput')?.value.trim();
    if (!query) { status('Enter a town, city or postal code first.', 'error'); return; }
    setBusy(true); status('Searching location…');
    try {
      const url = `${GEO_URL}?name=${encodeURIComponent(query)}&count=8&language=en&format=json`;
      const result = await fetchJson(url);
      const places = result.results || [];
      const select = $('weatherLocationResults');
      if (!places.length) { status('No matching location found. Try adding the district or country.', 'error'); if (select) select.hidden = true; return; }
      if (select) {
        select.innerHTML = '<option value="">Choose the correct location…</option>' + places.map((p, i) => `<option value="${i}">${escapeHtml([p.name,p.admin1,p.country].filter(Boolean).join(', '))}</option>`).join('');
        select.hidden = false; select.dataset.places = JSON.stringify(places.map(p => ({ name:p.name, admin1:p.admin1 || '', country:p.country || '', country_code:p.country_code || '', latitude:p.latitude, longitude:p.longitude, timezone:p.timezone || 'auto' })));
        if (places.length === 1) { select.value = '0'; await chooseSearchResult(); }
        else status(`${places.length} locations found. Select your district/city from the list.`, 'good');
      }
    } catch (error) { status(error.message, 'error'); }
    finally { setBusy(false); }
  }
  async function chooseSearchResult() {
    const select = $('weatherLocationResults');
    if (!select || select.value === '') return;
    let places = []; try { places = JSON.parse(select.dataset.places || '[]'); } catch (_) {}
    const place = places[Number(select.value)];
    if (place) { select.hidden = true; await loadForLocation(place); }
  }
  async function useDeviceLocation() {
    if (!navigator.geolocation) { status('This browser does not provide location access. Search for your city instead.', 'error'); return; }
    setBusy(true); status('Requesting your device location…');
    navigator.geolocation.getCurrentPosition(async position => {
      const { latitude, longitude, accuracy } = position.coords;
      const isIndia = latitude >= 6.5 && latitude <= 37.6 && longitude >= 68.1 && longitude <= 97.4;
      await loadForLocation({ name: 'My current location', admin1: '', country: isIndia ? 'India' : '', country_code: isIndia ? 'IN' : '', latitude, longitude, timezone: 'auto', accuracy, source: 'gps' });
      setBusy(false);
    }, error => {
      const reasons = { 1:'Location permission was denied. Search for your city or enable location permission in the browser.', 2:'Your current location could not be determined. Try again or search for your city.', 3:'Location request timed out. Try again or search for your city.' };
      status(reasons[error.code] || 'Unable to read device location.', 'error'); setBusy(false);
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }
  async function loadForLocation(location) {
    setLocation({ ...location, source: location.source || 'search' }); setBusy(true); status(location.source === 'gps' ? 'GPS fix received · fetching local weather…' : 'Fetching current weather and 7-day forecast…');
    try {
      const params = new URLSearchParams({
        latitude: String(location.latitude), longitude: String(location.longitude),
        current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,weather_code,wind_speed_10m',
        hourly: 'temperature_2m,precipitation_probability,precipitation,et0_fao_evapotranspiration',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,et0_fao_evapotranspiration',
        timezone: 'auto', temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm', timeformat: 'iso8601', forecast_days: '7', past_days: '7'
      });
      const data = await fetchJson(`${FORECAST_URL}?${params.toString()}`);
      if (!data.current || !data.daily || !Array.isArray(data.daily.time)) throw new Error('Weather service returned an incomplete forecast.');
      state.weather = data; state.fetchedAt = new Date().toISOString();
      state.location.timezone = data.timezone || location.timezone || 'auto';
      updateLocationMap();
      writeJson(CACHE_KEY, { location: state.location, weather: data, fetchedAt: state.fetchedAt });
      render(); status(`Weather updated · ${state.location.timezone}`, 'good');
    } catch (error) {
      const cached = readJson(CACHE_KEY, null);
      if (cached?.weather) { state.weather = cached.weather; state.location = cached.location || location; state.fetchedAt = cached.fetchedAt; if (state.location) setLocation(state.location); render(); status(`Live update failed; showing saved weather. ${error.message}`, 'error'); }
      else { status(error.message, 'error'); text('weatherCurrentPlace', [location.name, location.admin1, location.country].filter(Boolean).join(', ')); }
    } finally { setBusy(false); }
  }
  function getSoilStats() {
    const rows = state.farmContext.sensorRows || [];
    const cutoff = Date.now() - 30 * 86400000;
    const valid = rows.map(row => ({ date: new Date(row.created_at || row.timestamp), value: Number(row.soil_moisture), valid: row.soil_ok !== false }))
      .filter(row => row.valid && !Number.isNaN(row.date.getTime()) && row.date.getTime() >= cutoff && Number.isFinite(row.value) && row.value >= 0 && row.value <= 100);
    // Persist browser-observed samples so crop suggestions can use soil history after a reload.
    const stored = readJson(SOIL_KEY, []);
    const combined = new Map();
    const sampleRows = [...(Array.isArray(stored) ? stored : []), ...valid.map(row => ({ created_at: row.date.toISOString(), soil_moisture: row.value }))];
    sampleRows.forEach(row => {
      const stamp = new Date(row.created_at || row.timestamp);
      const value = Number(row.soil_moisture);
      if (Number.isNaN(stamp.getTime()) || !Number.isFinite(value) || value < 0 || value > 100) return;
      // Retain one latest reading per 15-minute bucket. This makes the saved
      // 30-day history useful instead of filling storage with 2-second packets.
      const bucket = Math.floor(stamp.getTime() / (15 * 60 * 1000)) * (15 * 60 * 1000);
      const key = new Date(bucket).toISOString();
      const previous = combined.get(key);
      if (!previous || stamp.getTime() > new Date(previous.sampled_at).getTime()) {
        combined.set(key, { created_at: key, sampled_at: stamp.toISOString(), soil_moisture: value });
      }
    });
    const all = [...combined.values()].sort((a,b) => new Date(b.created_at) - new Date(a.created_at)).slice(0,3000);
    writeJson(SOIL_KEY, all);
    const last30 = all.filter(row => new Date(row.created_at).getTime() >= cutoff);
    const values = last30.map(row => Number(row.soil_moisture));
    if (!values.length) return { count:0, average:null, latest:null, min:null, max:null, label:'No recent soil history' };
    const average = values.reduce((sum, v) => sum + v, 0) / values.length;
    let label = average < 30 ? 'Relatively dry readings' : average > 70 ? 'Relatively wet readings' : 'Moderate relative readings';
    return { count:values.length, average, latest:values[0], min:Math.min(...values), max:Math.max(...values), label };
  }
  function forecastSummary(data) {
    const daily = data?.daily || {}; const times = daily.time || [];
    const currentDate = String(data?.current?.time || new Date().toISOString()).slice(0,10);
    const indices = times.map((time, index) => ({ time, index })).filter(item => item.time >= currentDate).slice(0,7).map(item => item.index);
    const rain = indices.reduce((sum, i) => sum + (Number(daily.precipitation_sum?.[i]) || 0), 0);
    const maxTemp = indices.length ? Math.max(...indices.map(i => Number(daily.temperature_2m_max?.[i])).filter(Number.isFinite)) : null;
    const maxProb = indices.length ? Math.max(...indices.map(i => Number(daily.precipitation_probability_max?.[i])).filter(Number.isFinite)) : null;
    const pastIndices = times.map((time, index) => ({ time, index })).filter(item => item.time < currentDate).slice(-7).map(item => item.index);
    const pastRain = pastIndices.reduce((sum, i) => sum + (Number(daily.precipitation_sum?.[i]) || 0), 0);
    return { indices, rain, maxTemp: Number.isFinite(maxTemp) ? maxTemp : null, maxProb: Number.isFinite(maxProb) ? maxProb : null, pastIndices, pastRain };
  }
  function cropSuggestions(dateParts, season, soil, weather, location) {
    const countryCode = String(location?.country_code || '').toUpperCase();
    if (countryCode !== 'IN') return {
      cards: [],
      note: 'The weather page is global, but the built-in crop-calendar suggestions are currently limited to broad Indian Rabi, Kharif and Zaid seasons. For another country, use a local agricultural extension calendar rather than applying an India calendar.'
    };
    const m = dateParts.month;
    let crops = [];
    if ([10,11,12,1,2,3].includes(m)) crops = [
      { name:'Wheat', type:'Rabi cereal', why:'A major cool-season crop across the Indo-Gangetic plains. Confirm the locally recommended sowing window and variety, especially for late planting.' },
      { name:'Mustard', type:'Rabi oilseed', why:'A common cool-season option in suitable regions. Check soil drainage, local variety recommendations and irrigation needs.' },
      { name:'Chickpea (gram)', type:'Rabi pulse', why:'A cool-season pulse for suitable, well-drained fields. Avoid waterlogged plots and verify local sowing guidance.' },
      { name:'Barley or peas', type:'Rabi alternatives', why:'Potential cool-season alternatives where local climate, market access and soil conditions suit them.' }
    ];
    else if ([4,5].includes(m)) crops = [
      { name:'Summer moong', type:'Zaid pulse', why:'A short-duration summer pulse grown in suitable irrigated areas. Heat and reliable irrigation are important.' },
      { name:'Cucumber', type:'Summer vegetable', why:'A warm-season crop option where water, trellising/field management and market access are available.' },
      { name:'Watermelon or muskmelon', type:'Summer cucurbit', why:'Consider only where the field, temperature, water supply and local calendar are suitable.' }
    ];
    else if ([6,7,8,9].includes(m)) crops = [
      { name:'Maize', type:'Kharif cereal', why:'A monsoon-season crop in many regions. Use a locally recommended hybrid/variety and avoid waterlogged fields.' },
      { name:'Rice', type:'Kharif cereal', why:'Consider only with suitable soil, assured water and a locally suitable planting method; it is water-intensive.' },
      { name:'Pearl millet / sorghum', type:'Kharif millets', why:'Potential options in suitable warmer or relatively drier regions; confirm district-specific recommendations.' },
      { name:'Moong or other pulses', type:'Kharif pulse', why:'Shorter-duration pulse options depend on rainfall timing, drainage and local varieties.' }
    ];
    else crops = [
      { name:'Plan the next season', type:'Transition period', why:'Use the next local sowing window, soil test and forecast trend to choose the crop. Do not sow only from a monthly suggestion.' },
      { name:'Review field rotation', type:'Rotation planning', why:'Compare the crop currently recorded for each plot and avoid repeating the same crop without considering rotation and disease pressure.' }
    ];
    const region = location?.admin1 ? ` Selected administrative region: ${location.admin1}.` : '';
    let note = `${region} These are seasonal candidates, not a field-specific agronomic prescription. Select using soil texture, pH, nutrient test, irrigation availability, seed variety, previous crop and local extension guidance.`;
    if (soil.average !== null) {
      if (soil.average < 30) note += ' Your recent calibrated probe history is relatively dry; check water availability and field moisture before sowing or transplanting.';
      else if (soil.average > 70) note += ' Your recent calibrated probe history is relatively wet; check drainage and waterlogging risk before choosing a crop.';
      else note += ' Your recent probe readings are in a moderate relative range; this does not replace a soil texture, pH or nutrient test.';
    } else note += ' No recent soil history is available yet, so the list is based on season only.';
    if (weather.pastRain >= 35) note += ` The previous 7 days show about ${Math.round(weather.pastRain)} mm of precipitation; check field drainage and actual field conditions.`;
    if (weather.rain >= 35) note += ` The upcoming 7-day forecast totals about ${Math.round(weather.rain)} mm of precipitation; review the daily rain forecast before field operations.`;
    if (Number.isFinite(weather.maxTemp) && weather.maxTemp >= 35) note += ` A high near ${Math.round(weather.maxTemp)} °C appears in the forecast; consider heat stress and establishment risk.`;
    const recorded = new Set((state.farmContext.cropRecords || []).map(row => String(row.crop || '').toLowerCase()));
    return { cards: crops.filter(crop => !recorded.has(crop.name.toLowerCase())).slice(0,3), note };
  }
  function render() {
    if (!state.weather) return;
    const data = state.weather, current = data.current || {}, daily = data.daily || {};
    applyWeatherTheme(current);
    updateLocationMap();
    const dateParts = localDateParts(data);
    const season = getSeason(dateParts.month, String(state.location?.country_code || '').toUpperCase(), dateParts.year);
    text('weatherSeasonShort', season.label.replace(' · ', ' '));
    const soil = getSoilStats();
    const outlook = forecastSummary(data);
    const placeName = [state.location?.name, state.location?.admin1, state.location?.country].filter(Boolean).join(', ') || 'Selected location';
    text('weatherCurrentPlace', placeName);
    text('weatherCurrentTemp', `${number(current.temperature_2m,0)}°`);
    text('weatherCurrentCondition', `${weatherLabel(current.weather_code)} · Feels like ${number(current.apparent_temperature,0)}°C`);
    text('weatherCurrentIcon', weatherSymbol(current.weather_code, current.is_day));
    text('weatherCurrentTime', `${dateParts.date || 'Local date'} · ${dateParts.time || 'Local time'} · ${data.timezone || 'Location time zone'}`);
    text('weatherDateMain', dateParts.date || new Date().toLocaleDateString());
    text('weatherDateSecondary', `Calendar year ${dateParts.year} · ${dateParts.monthName || ''} · ${season.yearLabel}`);
    text('weatherSeasonPill', season.label);
    text('weatherSeasonExplanation', season.explanation);
    text('weatherHumidity', `${number(current.relative_humidity_2m)}%`);
    text('weatherWind', `${number(current.wind_speed_10m)} km/h`);
    text('weatherRainNow', `${number(current.precipitation,1)} mm`);
    text('weatherRainWeek', `${number(outlook.rain,1)} mm`);
    text('weatherRainProbability', outlook.maxProb == null ? '—' : `${Math.round(outlook.maxProb)}%`);
    text('weatherPastRain', outlook.pastIndices.length ? `${number(outlook.pastRain,1)} mm` : '—');
    text('weatherPastRainDetails', outlook.pastIndices.length ? `${outlook.pastIndices.length} recent days · model history` : 'Recent weather unavailable');
    const et0Values = outlook.indices.map(index => Number(daily.et0_fao_evapotranspiration?.[index])).filter(Number.isFinite);
    text('weatherET0', et0Values.length ? `${number(et0Values.reduce((a,b) => a + b, 0),1)} mm` : '—');
    const currentIcon = $('weatherCurrentIcon'); if (currentIcon) currentIcon.textContent = weatherSymbol(current.weather_code, current.is_day);
    const forecastHost = $('weatherForecastGrid');
    const currentDate = String(current.time || new Date().toISOString()).slice(0,10);
    const forecastIndexes = (daily.time || []).map((date,index)=>({date,index})).filter(item=>item.date>=currentDate).slice(0,7);
    if (forecastHost) forecastHost.innerHTML = forecastIndexes.map(({date,index}) => {
      const d = new Date(`${date}T12:00:00`);
      const day = d.toLocaleDateString(undefined,{weekday:'short'});
      return `<article class="weather-day-card"><div class="day-name">${escapeHtml(day)}</div><div class="day-icon">${weatherSymbol(daily.weather_code?.[index])}</div><div class="day-range"><span>${number(daily.temperature_2m_max?.[index])}°</span><span>${number(daily.temperature_2m_min?.[index])}°</span></div><div class="day-rain">☔ ${number(daily.precipitation_probability_max?.[index])}% · ${number(daily.precipitation_sum?.[index],1)} mm</div></article>`;
    }).join('') || '<div class="weather-loading">No daily forecast values were returned.</div>';
    const outlookHost = $('weatherOutlookRows');
    const maxRain = Math.max(1, ...forecastIndexes.map(({index}) => Number(daily.precipitation_sum?.[index]) || 0));
    if (outlookHost) outlookHost.innerHTML = forecastIndexes.slice(0,5).map(({date,index}) => {
      const rain = Number(daily.precipitation_sum?.[index]) || 0;
      const prob = Number(daily.precipitation_probability_max?.[index]);
      return `<div class="weather-outlook-row"><b>${escapeHtml(new Date(`${date}T12:00:00`).toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'}))}</b><div class="weather-outlook-track"><i style="width:${Math.min(100,(rain/maxRain)*100)}%"></i></div><small>${Number.isFinite(prob)?Math.round(prob)+'%':'—'}</small><span class="weather-outlook-value">${rain.toFixed(1)} mm</span></div>`;
    }).join('') || '<div class="weather-loading">Forecast unavailable.</div>';
    const soilHost = $('weatherSoilContext');
    if (soilHost) {
      if (soil.count) soilHost.innerHTML = `<div class="weather-soil-summary"><div class="weather-soil-stat"><span>30-DAY MEAN</span><b>${soil.average.toFixed(1)}%</b></div><div class="weather-soil-stat"><span>LATEST</span><b>${soil.latest.toFixed(1)}%</b></div><div class="weather-soil-stat"><span>SAMPLES</span><b>${soil.count}</b></div></div><div class="weather-soil-note"><b>${escapeHtml(soil.label)}.</b> Range over stored readings: ${soil.min.toFixed(1)}–${soil.max.toFixed(1)}%. These are relative calibrated probe percentages, not volumetric soil-water content or a laboratory soil test.</div>`;
      else soilHost.innerHTML = '<div class="weather-soil-empty">No valid soil-moisture history has been received in this browser yet. Connect the ESP32 and collect readings; the planner will use the last 30 days of saved samples.</div>';
    }
    const cropPlan = cropSuggestions(dateParts, season, soil, outlook, state.location || {});
    const cropHost = $('weatherCropSuggestions');
    if (cropHost) cropHost.innerHTML = cropPlan.cards.length ? cropPlan.cards.map((crop,index)=>`<article class="weather-crop-card"><div class="weather-crop-top"><div><h3>${escapeHtml(crop.name)}</h3><div class="crop-type">${escapeHtml(crop.type)}</div></div><span class="crop-season-tag">${index===0?'SEASONAL PICK':'ALTERNATIVE'}</span></div><p>${escapeHtml(crop.why)}</p></article>`).join('') : `<div class="weather-soil-empty">${escapeHtml(cropPlan.note)}</div>`;
    text('weatherCropNote', cropPlan.note);
    text('weatherCropRecordCount', `${(state.farmContext.cropRecords || []).length} crop records available`);
    const fetched = state.fetchedAt ? new Date(state.fetchedAt) : null;
    text('weatherUpdated', fetched ? `Forecast refreshed · ${dateParts.time || 'local time'} at selected location` : 'Saved forecast');
    const attribution = $('weatherAttribution'); if (attribution) attribution.innerHTML = 'Weather data by <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> · Night landscape photo by <a href="https://www.pexels.com/photo/agriculture-field-on-starry-night-4778465/" target="_blank" rel="noopener">Elias Tigiser / Pexels</a> · Location data based on GeoNames';
  }
  function restoreCache() {
    const cached = readJson(CACHE_KEY, null);
    if (cached?.weather && cached?.location) {
      state.weather = cached.weather; state.location = state.location || cached.location; state.fetchedAt = cached.fetchedAt || null;
      if (state.location) setLocation(state.location);
      render(); status('Showing the last saved forecast. Refresh for live data.', '');
    } else if (state.location) setLocation(state.location);
    else status('Choose your location to load live weather and crop planning.');
  }
  function setFarmContext(context) {
    state.farmContext = {
      cropRecords: Array.isArray(context?.cropRecords) ? context.cropRecords : state.farmContext.cropRecords,
      sensorRows: Array.isArray(context?.sensorRows) ? context.sensorRows : state.farmContext.sensorRows
    };
    const stamps = state.farmContext.sensorRows.map(row => new Date(row.created_at || row.timestamp).getTime()).filter(Number.isFinite);
    const newestStamp = stamps.length ? new Date(Math.max(...stamps)).toISOString() : '';
    if (newestStamp && newestStamp !== state.lastSoilContextStamp) {
      state.lastSoilContextStamp = newestStamp;
      getSoilStats();
    }
    const weatherPageActive = $('page-weather')?.classList.contains('active');
    if (state.weather && weatherPageActive) render();
  }
  function init() {
    if (state.started) return; state.started = true;
    initMiniMap();
    restoreCache();
    $('weatherSearchButton')?.addEventListener('click', searchLocation);
    $('weatherLocationInput')?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); searchLocation(); } });
    $('weatherLocationResults')?.addEventListener('change', chooseSearchResult);
    $('weatherUseLocation')?.addEventListener('click', useDeviceLocation);
    $('weatherRefresh')?.addEventListener('click', () => state.location ? loadForLocation(state.location) : useDeviceLocation());
    if (state.location) loadForLocation(state.location);
  }
  function reloadAccountWeather() {
    state.location = readJson(LOCATION_KEY, null);
    const cached = readJson(CACHE_KEY, null);
    state.weather = cached?.weather || null;
    state.fetchedAt = cached?.fetchedAt || null;
    if (state.location) {
      text('weatherLocationLabel', [state.location.name, state.location.admin1, state.location.country].filter(Boolean).join(', '));
      updateLocationMap();
      if (state.weather) render();
      else if (state.started && $('page-weather')?.classList.contains('active')) loadForLocation(state.location);
    } else {
      state.weather = null;
      state.fetchedAt = null;
      status('Choose your location to load live weather and crop planning.');
    }
  }
  window.addEventListener('farmvoice:authenticated', reloadAccountWeather);
  window.addEventListener('farmvoice:accountdata:loaded', reloadAccountWeather);
  function onPageOpen() { init(); if (!state.weather && state.location && !state.busy) loadForLocation(state.location); if (state.map) setTimeout(() => state.map && state.map.invalidateSize(), 180); }
  window.FarmVoiceWeather = { init, onPageOpen, setFarmContext, refresh: () => state.location && loadForLocation(state.location), useDeviceLocation, reloadAccountWeather };
})();
