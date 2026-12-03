(async () => {
  'use strict';
  await (window.FarmVoiceAuth?.ready || Promise.resolve());

  const $ = (id) => document.getElementById(id);
  const config = window.FARMVOICE_CONFIG || {};
  const STORAGE_API_KEY = 'farmvoice_api_base_url';
  const TOKEN_KEY = 'farmvoice_control_token';
  const CROP_RECORDS_KEY = 'farmvoice_crop_records_v1';
  const IRRIGATION_EVENTS_KEY = 'farmvoice_irrigation_events_v1';
  const WATERING_CYCLES_KEY = 'farmvoice_watering_cycles_v1';
  const PUMP_TRACKER_KEY = 'farmvoice_pump_tracker_v1';
  const CROP_DIAGNOSES_KEY = 'farmvoice_crop_diagnoses_v1';
  const apiBase = () => (localStorage.getItem(STORAGE_API_KEY) || config.API_BASE_URL || '').trim().replace(/\/$/, '');
  const accountStorageKey = key => window.FarmVoiceAuth?.storageKey(key) || `farmvoice:account:unassigned:${key}`;
  const staleAfter = Number(config.DEVICE_STALE_AFTER_MS || 45000);
  const pollInterval = Math.max(3000, Number(config.POLL_INTERVAL_MS || 5000));

  function readLocalRecord(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(accountStorageKey(key)) || 'null');
      return value == null ? fallback : value;
    } catch (_) { return fallback; }
  }

  const state = {
    page: 'overview', apiOnline: false, deviceOnline: false, telemetry: null,
    telemetryTime: null, history: [], pumpHistory: [], settings: { auto_enabled: true, threshold: 30, stop_threshold: 80 },
    pumpState: null, pumpStateKnown: false, lastPoll: null, pollBusy: false,
    token: sessionStorage.getItem(TOKEN_KEY) || '',
    chatBusy: false,
    serialPort: null, serialPorts: [], serialSelectedPort: null, serialReader: null,
    serialReadTask: null, serialStopRequested: false, serialConnected: false,
    serialTelemetry: null, serialPartial: {}, serialLastPacket: null,
    serialHistory: [], serialLastHistoryAt: 0, serialLineBuffer: '', serialLineCount: 0,
    localSeq: 0, localBridgeAvailable: false, serialPortName: '', localPollBusy: false, lastPortScanAt: 0, portListSignature: null,
    cropRecords: readLocalRecord(CROP_RECORDS_KEY, []),
    irrigationEvents: readLocalRecord(IRRIGATION_EVENTS_KEY, []),
    wateringCycles: readLocalRecord(WATERING_CYCLES_KEY, []),
    pumpTracker: readLocalRecord(PUMP_TRACKER_KEY, { lastPumpState: null, lastMode: '', lastAutoEnabled: null, activeCycle: null }),
    activeWateringCycle: null, lastObservedTelemetryAt: null, recordTab: 'crops'
  };
  state.cropRecords = Array.isArray(state.cropRecords) ? state.cropRecords : [];
  state.irrigationEvents = Array.isArray(state.irrigationEvents) ? state.irrigationEvents : [];
  state.wateringCycles = Array.isArray(state.wateringCycles) ? state.wateringCycles : [];
  state.pumpTracker = state.pumpTracker && typeof state.pumpTracker === 'object'
    ? state.pumpTracker : { lastPumpState: null, lastMode: '', lastAutoEnabled: null, activeCycle: null };
  state.activeWateringCycle = state.pumpTracker.activeCycle || null;
  if (state.activeWateringCycle) {
    state.activeWateringCycle.observed_start = false;
    state.activeWateringCycle.note = `${state.activeWateringCycle.note || 'Pump was reported ON.'} The browser session restarted; the exact start time may be earlier than this session.`;
  }

  const PAGE_NAMES = {
    overview: 'Overview', weather: 'Season & Weather', monitoring: 'Live monitoring', hardware: 'Connect hardware', crop: 'Crop Doctor',
    assistant: 'Farm assistant', irrigation: 'Irrigation', history: 'Farm records', about: 'About Farm Voice'
  };

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function fmtNumber(value, decimals = 1) {
    return Number.isFinite(Number(value)) ? Number(value).toFixed(decimals) : '—';
  }

  function timeAgo(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '—';
    const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
    if (seconds < 5) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    const mins = Math.floor(seconds / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function fullTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function localDateInputValue() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function saveLocalRecords() {
    try {
      localStorage.setItem(accountStorageKey(CROP_RECORDS_KEY), JSON.stringify(state.cropRecords.slice(0, 500)));
      localStorage.setItem(accountStorageKey(IRRIGATION_EVENTS_KEY), JSON.stringify(state.irrigationEvents.slice(0, 1000)));
      localStorage.setItem(accountStorageKey(WATERING_CYCLES_KEY), JSON.stringify(state.wateringCycles.slice(0, 500)));
      localStorage.setItem(accountStorageKey(PUMP_TRACKER_KEY), JSON.stringify(state.pumpTracker));
      setText('recordsLastSaved', `Saved to ${window.FarmVoiceAuth?.getSession()?.profile?.farm_name || 'your farm'} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      scheduleAccountDataSync();
    } catch (error) {
      toast('Browser storage is full. Export your records and remove older entries.', 'error');
    }
  }

  let accountSaveTimer = 0;
  let accountSaveInProgress = false;
  let accountSavePending = false;

  function accountDataPayload() {
    const readScoped = key => { try { return JSON.parse(localStorage.getItem(accountStorageKey(key)) || 'null'); } catch (_) { return null; } };
    return {
      crop_records: state.cropRecords.slice(0, 500),
      irrigation_events: state.irrigationEvents.slice(0, 1000),
      watering_cycles: state.wateringCycles.slice(0, 500),
      pump_tracker: state.pumpTracker,
      weather_location: readScoped('farmvoice_weather_location_v1'),
      weather_cache: readScoped('farmvoice_weather_cache_v1'),
      weather_soil_history: readScoped('farmvoice_weather_soil_history_v1'),
      crop_diagnoses: readScoped(CROP_DIAGNOSES_KEY) || []
    };
  }

  function scheduleAccountDataSync() {
    if (!window.FarmVoiceAuth?.getSession()) return;
    window.clearTimeout(accountSaveTimer);
    accountSaveTimer = window.setTimeout(async () => {
      if (accountSaveInProgress) { accountSavePending = true; return; }
      accountSaveInProgress = true;
      try {
        await localRequest('/account/data', { method: 'PUT', body: { data: accountDataPayload() }, timeout: 9000 });
      } catch (error) {
        setText('recordsLastSaved', 'Saved on this device · server sync unavailable');
      } finally {
        accountSaveInProgress = false;
        if (accountSavePending) { accountSavePending = false; scheduleAccountDataSync(); }
      }
    }, 500);
  }

  async function syncAccountDataNow() {
    if (!window.FarmVoiceAuth?.getSession()) return false;
    window.clearTimeout(accountSaveTimer);
    // Let any already-running save finish before pushing the freshest browser snapshot.
    const waitStarted = Date.now();
    while (accountSaveInProgress && Date.now() - waitStarted < 12000) {
      await new Promise(resolve => window.setTimeout(resolve, 25));
    }
    if (accountSaveInProgress) throw new Error('Farm records are still syncing. Please retry the assessment.');
    window.clearTimeout(accountSaveTimer);
    accountSavePending = false;
    accountSaveInProgress = true;
    try {
      await localRequest('/account/data', { method: 'PUT', body: { data: accountDataPayload() }, timeout: 12000 });
      return true;
    } finally {
      accountSaveInProgress = false;
      if (accountSavePending) {
        accountSavePending = false;
        scheduleAccountDataSync();
      }
    }
  }

  function writeScopedRecord(key, value) {
    try { localStorage.setItem(accountStorageKey(key), JSON.stringify(value)); } catch (_) {}
  }

  async function loadAccountDataFromServer() {
    if (!window.FarmVoiceAuth?.getSession()) return;
    try {
      const result = await localRequest('/account/data', { timeout: 9000 });
      if (result.has_data && result.data) {
        const data = result.data;
        state.cropRecords = Array.isArray(data.crop_records) ? data.crop_records : [];
        state.irrigationEvents = Array.isArray(data.irrigation_events) ? data.irrigation_events : [];
        state.wateringCycles = Array.isArray(data.watering_cycles) ? data.watering_cycles : [];
        state.pumpTracker = data.pump_tracker && typeof data.pump_tracker === 'object'
          ? data.pump_tracker : { lastPumpState: null, lastMode: '', lastAutoEnabled: null, activeCycle: null };
        state.activeWateringCycle = state.pumpTracker.activeCycle || null;
        writeScopedRecord(CROP_RECORDS_KEY, state.cropRecords);
        writeScopedRecord(IRRIGATION_EVENTS_KEY, state.irrigationEvents);
        writeScopedRecord(WATERING_CYCLES_KEY, state.wateringCycles);
        writeScopedRecord(PUMP_TRACKER_KEY, state.pumpTracker);
        if (Object.prototype.hasOwnProperty.call(data, 'weather_location')) writeScopedRecord('farmvoice_weather_location_v1', data.weather_location);
        if (Object.prototype.hasOwnProperty.call(data, 'weather_cache')) writeScopedRecord('farmvoice_weather_cache_v1', data.weather_cache);
        if (Object.prototype.hasOwnProperty.call(data, 'weather_soil_history')) writeScopedRecord('farmvoice_weather_soil_history_v1', data.weather_soil_history);
        if (Object.prototype.hasOwnProperty.call(data, 'crop_diagnoses')) writeScopedRecord(CROP_DIAGNOSES_KEY, data.crop_diagnoses);
      } else {
        scheduleAccountDataSync();
      }
      renderRecordsWorkspace();
      renderHistoryTable();
      renderCharts();
      window.dispatchEvent(new CustomEvent('farmvoice:accountdata:loaded'));
      window.FarmVoiceWeather?.setFarmContext({ cropRecords: state.cropRecords, sensorRows: chartRows() });
    } catch (error) {
      setText('recordsLastSaved', 'Using records saved on this device');
    }
  }

  function formatDuration(totalSeconds) {
    if (totalSeconds === null || totalSeconds === undefined || totalSeconds === '' || !Number.isFinite(Number(totalSeconds)) || Number(totalSeconds) < 0) return '—';
    const seconds = Math.floor(Number(totalSeconds));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${remainder}s`;
    return `${remainder}s`;
  }

  function recordTimestamp(value) {
    const date = value instanceof Date ? value : new Date(value || Date.now());
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }

  function addIrrigationEvent(event, timestamp = new Date()) {
    const row = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: recordTimestamp(timestamp),
      event: String(event.event || 'CONTROLLER EVENT'),
      mode: String(event.mode || 'UNKNOWN'),
      soil: event.soil !== null && event.soil !== undefined && Number.isFinite(Number(event.soil)) ? Number(event.soil) : null,
      detail: String(event.detail || '')
    };
    state.irrigationEvents.unshift(row);
    state.irrigationEvents = state.irrigationEvents.slice(0, 1000);
    saveLocalRecords();
    renderIrrigationHistory();
  }

  function currentRecordMode(telemetry) {
    if (telemetry.manual_override_active === true) return 'MANUAL OVERRIDE';
    const reported = String(telemetry.control_mode || '').toUpperCase();
    if (reported && reported !== 'UNKNOWN') return reported;
    if (telemetry.auto_mode === true || telemetry.auto_enabled === true) return 'AUTO';
    return 'MANUAL';
  }

  // Convert ESP32 telemetry transitions into locally stored pump events and
  // complete watering cycles. This deliberately records only transitions
  // the website actually observes; it never invents events during offline time.
  function captureIrrigationTelemetry(telemetry, timestamp = new Date()) {
    if (!telemetry || typeof telemetry !== 'object') return;
    const pumpState = typeof telemetry.pump_state === 'boolean' ? telemetry.pump_state : null;
    const mode = currentRecordMode(telemetry);
    const soilRaw = telemetry.soil_moisture ?? telemetry.soil;
    const soil = soilRaw == null ? null : Number(soilRaw);
    const validSoil = Number.isFinite(soil) && soil >= 0 && soil <= 100 ? soil : null;
    const stamp = recordTimestamp(timestamp);
    const packetTimeMs = new Date(stamp).getTime();
    const observationGapSeconds = state.lastObservedTelemetryAt === null ? null : Math.max(0, (packetTimeMs - state.lastObservedTelemetryAt) / 1000);
    const observationGapTooLong = observationGapSeconds !== null && observationGapSeconds > (staleAfter / 1000);
    const previousTrackerJSON = JSON.stringify(state.pumpTracker);
    const previousMode = String(state.pumpTracker.lastMode || '');
    const previousAuto = state.pumpTracker.lastAutoEnabled;
    const previousPump = typeof state.pumpTracker.lastPumpState === 'boolean' ? state.pumpTracker.lastPumpState : null;

    if (previousMode && mode && previousMode !== mode) {
      const resumed = previousMode === 'MANUAL OVERRIDE' && mode === 'AUTO';
      addIrrigationEvent({
        event: resumed ? 'AUTO RESUMED' : 'MODE CHANGE', mode, soil: validSoil,
        detail: resumed ? 'The 10-second manual override ended and automatic watering resumed on the ESP32.' : `${previousMode} → ${mode}`
      }, stamp);
    }
    if (typeof telemetry.auto_enabled === 'boolean' && typeof previousAuto === 'boolean' && previousAuto !== telemetry.auto_enabled) {
      addIrrigationEvent({
        event: telemetry.auto_enabled ? 'AUTO ENABLED' : 'AUTO DISABLED', mode, soil: validSoil,
        detail: telemetry.auto_enabled ? 'Automatic irrigation was enabled.' : 'Automatic irrigation was disabled.'
      }, stamp);
    }

    if (pumpState !== null) {
      const autoStarted = telemetry.pump_is_automatic === true;
      const source = autoStarted ? 'AUTO' : (mode === 'MANUAL OVERRIDE' || mode === 'MANUAL' ? 'MANUAL' : mode);
      if (previousPump === null && pumpState === true && !state.activeWateringCycle) {
        state.activeWateringCycle = {
          id: `cycle-${Date.now().toString(36)}`, started_at: stamp,
          start_soil: validSoil, end_soil: null, source,
          note: 'Pump was already running when Farm Voice first observed it; actual start may be earlier.',
          observed_start: false
        };
        addIrrigationEvent({ event: 'PUMP ALREADY ON', mode: source, soil: validSoil, detail: 'Pump was already running when telemetry connection began; the actual start time is unknown.' }, stamp);
      } else if (previousPump === false && pumpState === true) {
        state.activeWateringCycle = {
          id: `cycle-${Date.now().toString(36)}`, started_at: stamp,
          start_soil: validSoil, end_soil: null, source,
          note: 'Start time is the first telemetry packet showing the pump ON.',
          observed_start: true
        };
        addIrrigationEvent({ event: 'PUMP ON', mode: source, soil: validSoil, detail: source === 'AUTO' ? 'Automatic watering started; controller reported pump_is_automatic.' : 'Manual pump start observed from the controller.' }, stamp);
      } else if (previousPump === true && pumpState === false) {
        const active = state.activeWateringCycle;
        const startedAt = active ? new Date(active.started_at).getTime() : NaN;
        const endedAt = new Date(stamp).getTime();
        const canMeasureDuration = Boolean(active && active.observed_start === true && !observationGapTooLong && Number.isFinite(startedAt));
        const durationSeconds = canMeasureDuration ? Math.max(0, Math.round((endedAt - startedAt) / 1000)) : null;
        const stopThreshold = Number(telemetry.stop_threshold ?? telemetry.stopThreshold ?? state.settings.stop_threshold ?? 80);
        let detail = 'Pump OFF transition observed from ESP32 telemetry.';
        if (mode === 'AUTO' && validSoil !== null && validSoil >= stopThreshold) detail = `Automatic stop observed at ${Math.round(validSoil)}% soil moisture (stop threshold ${stopThreshold}%).`;
        else if (mode === 'MANUAL OVERRIDE') detail = 'Pump OFF observed during a manual override.';
        if (!canMeasureDuration) detail += observationGapTooLong ? ' Exact runtime unavailable because telemetry had a long gap.' : ' Exact runtime unavailable because the start was not observed in this browser session; the start timestamp is approximate or unknown.';
        const cycle = {
          ...(active || { id: `cycle-${Date.now().toString(36)}`, started_at: null, source: mode, note: 'Start packet was not captured.' }),
          ended_at: stamp, end_soil: validSoil, duration_seconds: durationSeconds,
          stop_detail: detail
        };
        state.wateringCycles.unshift(cycle);
        state.wateringCycles = state.wateringCycles.slice(0, 500);
        state.activeWateringCycle = null;
        addIrrigationEvent({ event: 'PUMP OFF', mode, soil: validSoil, detail: durationSeconds === null ? detail : `${detail} Observed run: ${formatDuration(durationSeconds)}.` }, stamp);
        saveLocalRecords();
      }
    }

    state.lastObservedTelemetryAt = packetTimeMs;
    state.pumpTracker = {
      lastPumpState: pumpState === null ? state.pumpTracker.lastPumpState : pumpState,
      lastMode: mode || previousMode,
      lastAutoEnabled: typeof telemetry.auto_enabled === 'boolean' ? telemetry.auto_enabled : previousAuto,
      activeCycle: state.activeWateringCycle
    };
    if (JSON.stringify(state.pumpTracker) !== previousTrackerJSON) saveLocalRecords();
    renderIrrigationHistory();
    renderWateringCycles();
  }

  function renderCropHistory() {
    const tbody = $('cropHistoryTable');
    if (!tbody) return;
    setText('cropRecordCount', String(state.cropRecords.length));
    tbody.replaceChildren();
    if (!state.cropRecords.length) {
      const tr = document.createElement('tr'); const td = document.createElement('td');
      td.colSpan = 8; td.className = 'table-empty'; td.textContent = 'No crop entries yet. Add your first field record above.'; tr.appendChild(td); tbody.appendChild(tr); return;
    }
    state.cropRecords.forEach(record => {
      const tr = document.createElement('tr');
      const area = record.area !== null && record.area !== undefined && record.area !== '' ? `${record.area} ${record.area_unit || 'acre'}` : '—';
      const values = [record.crop, record.variety || '—', record.field, record.planting_date || '—', record.stage || 'Not specified', area, record.notes || '—'];
      values.forEach(value => { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); });
      const action = document.createElement('td');
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'records-delete'; remove.dataset.deleteCrop = record.id; remove.textContent = 'Remove';
      action.appendChild(remove); tr.appendChild(action); tbody.appendChild(tr);
    });
  }

  function renderIrrigationHistory() {
    const tbody = $('irrigationHistoryTable');
    if (!tbody) return;
    const rows = state.irrigationEvents;
    const starts = rows.filter(row => row.event === 'PUMP ON');
    const autoStarts = starts.filter(row => row.mode === 'AUTO');
    const manualStarts = starts.filter(row => row.mode !== 'AUTO');
    const totalRunSeconds = state.wateringCycles.reduce((sum, cycle) => sum + (Number(cycle.duration_seconds) || 0), 0);
    setText('irrigationEventCount', String(rows.length));
    setText('irrStartsMetric', String(starts.length));
    setText('irrAutoMetric', String(autoStarts.length));
    setText('irrManualMetric', String(manualStarts.length));
    setText('irrRuntimeMetric', formatDuration(totalRunSeconds));
    tbody.replaceChildren();
    if (!rows.length) {
      const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 5; td.className = 'table-empty';
      td.textContent = 'No pump events captured yet. Connect the website to the ESP32 to begin recording.'; tr.appendChild(td); tbody.appendChild(tr); return;
    }
    rows.slice(0, 300).forEach(row => {
      const tr = document.createElement('tr');
      const date = new Date(row.timestamp);
      const values = [row.event, Number.isNaN(date.getTime()) ? '—' : fullTime(date), row.mode || '—', row.soil == null ? '—' : `${Math.round(Number(row.soil))}%`, row.detail || '—'];
      values.forEach((value, index) => { const td = document.createElement('td'); td.textContent = value; if (index === 0) td.className = String(value).includes('PUMP ON') ? 'table-ok' : ''; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
  }

  function renderWateringCycles() {
    const tbody = $('wateringCycleTable');
    const active = state.activeWateringCycle;
    const completed = state.wateringCycles;
    const measuredCycles = completed.filter(cycle => cycle.duration_seconds !== null && cycle.duration_seconds !== undefined && Number.isFinite(Number(cycle.duration_seconds)));
    const totalSeconds = measuredCycles.reduce((sum, cycle) => sum + Number(cycle.duration_seconds), 0);
    const average = measuredCycles.length ? totalSeconds / measuredCycles.length : null;
    setText('cycleCountHeading', String(completed.length));
    setText('completedCycleMetric', String(completed.length));
    setText('totalCycleTimeMetric', formatDuration(totalSeconds));
    setText('averageCycleMetric', average === null ? '—' : formatDuration(average));
    setText('activeCycleStatus', active ? 'PUMP RUNNING' : 'PUMP OFF');
    $('activeCycleStatus')?.classList.toggle('running', Boolean(active));
    setText('activeCycleTitle', active ? 'Watering cycle in progress' : 'No active watering cycle');
    if (active) {
      const start = new Date(active.started_at);
      const duration = Number.isNaN(start.getTime()) ? null : Math.max(0, Math.round((Date.now() - start.getTime()) / 1000));
      setText('activeCycleDuration', duration === null ? '—' : formatDuration(duration));
      setText('activeCycleStarted', Number.isNaN(start.getTime()) ? '—' : fullTime(start));
      setText('activeCycleSoil', active.start_soil == null ? '—' : `${Math.round(Number(active.start_soil))}%`);
      setText('activeCycleMode', active.source || '—');
      setText('activeCycleNote', active.note || 'Pump is currently reported ON by the ESP32.');
    } else {
      setText('activeCycleDuration', '—'); setText('activeCycleStarted', '—'); setText('activeCycleSoil', '—'); setText('activeCycleMode', '—');
      setText('activeCycleNote', 'The next observed pump ON transition will open a watering cycle.');
    }
    if (!tbody) return;
    tbody.replaceChildren();
    if (!completed.length) {
      const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 8; td.className = 'table-empty'; td.textContent = 'No completed watering cycles yet.'; tr.appendChild(td); tbody.appendChild(tr); return;
    }
    completed.slice(0, 300).forEach((cycle, index) => {
      const tr = document.createElement('tr');
      const start = cycle.started_at ? new Date(cycle.started_at) : new Date(NaN); const end = cycle.ended_at ? new Date(cycle.ended_at) : new Date(NaN);
      const values = [String(completed.length - index), Number.isNaN(start.getTime()) ? '—' : fullTime(start), Number.isNaN(end.getTime()) ? '—' : fullTime(end), formatDuration(cycle.duration_seconds), cycle.start_soil == null ? '—' : `${Math.round(Number(cycle.start_soil))}%`, cycle.end_soil == null ? '—' : `${Math.round(Number(cycle.end_soil))}%`, cycle.source || '—', cycle.stop_detail || cycle.note || '—'];
      values.forEach(value => { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
  }

  function renderRecordsWorkspace() {
    renderCropHistory(); renderIrrigationHistory(); renderWateringCycles();
    setText('historyTotalMirror', String(chartRows().length));
    const savedCount = state.cropRecords.length + state.irrigationEvents.length + state.wateringCycles.length;
    window.FarmVoiceWeather?.setFarmContext({ cropRecords: state.cropRecords, sensorRows: chartRows() });
    if (savedCount && $('recordsLastSaved')?.textContent === 'No local records saved yet') {
      setText('recordsLastSaved', `${savedCount} saved local records loaded from this browser`);
    }
  }

  function setRecordTab(tab) {
    const valid = ['crops', 'irrigation', 'cycles', 'sensors'];
    if (!valid.includes(tab)) tab = 'crops';
    state.recordTab = tab;
    document.querySelectorAll('[data-record-tab]').forEach(button => {
      const active = button.dataset.recordTab === tab;
      button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-record-panel]').forEach(panel => {
      const active = panel.dataset.recordPanel === tab;
      panel.classList.toggle('active', active); panel.hidden = !active;
    });
    if (tab === 'crops') renderCropHistory();
    if (tab === 'irrigation') renderIrrigationHistory();
    if (tab === 'cycles') renderWateringCycles();
    if (tab === 'sensors') { renderHistoryTable(); renderCharts(); }
  }

  function createCropRecord(event) {
    event.preventDefault();
    const crop = $('cropName').value.trim();
    const field = $('cropField').value.trim();
    if (!crop || !field) { toast('Enter both a crop name and field/plot.', 'error'); return; }
    const areaRaw = $('cropArea').value.trim();
    const areaValue = areaRaw === '' ? null : Number(areaRaw);
    if (areaValue !== null && (!Number.isFinite(areaValue) || areaValue < 0)) { toast('Enter a valid crop area.', 'error'); return; }
    const record = {
      id: `crop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(), crop, variety: $('cropVariety').value.trim(), field,
      planting_date: $('cropPlantingDate').value || '', area: areaValue,
      area_unit: $('cropAreaUnit').value, stage: $('cropStage').value,
      notes: $('recordCropNotes').value.trim()
    };
    state.cropRecords.unshift(record); state.cropRecords = state.cropRecords.slice(0, 500);
    saveLocalRecords(); renderCropHistory();
    $('cropRecordForm').reset(); $('cropPlantingDate').value = localDateInputValue();
    toast(`Crop record saved: ${crop} · ${field}`, 'success');
  }

  function exportFarmRecords() {
    const headers = ['record_type','timestamp','crop','variety','field','planting_date','growth_stage','area','area_unit','event','mode','soil_moisture_percent','duration_seconds','detail'];
    const rows = [headers];
    state.cropRecords.forEach(row => rows.push(['CROP', row.created_at, row.crop, row.variety, row.field, row.planting_date, row.stage, row.area, row.area_unit, '', '', '', '', row.notes]));
    state.irrigationEvents.forEach(row => rows.push(['IRRIGATION_EVENT', row.timestamp, '', '', '', '', '', '', '', row.event, row.mode, row.soil, '', row.detail]));
    state.wateringCycles.forEach(row => rows.push(['WATERING_CYCLE', row.started_at, '', '', '', '', '', '', '', 'PUMP RUN', row.source, row.start_soil, row.duration_seconds, row.stop_detail || row.note]));
    chartRows().forEach(row => rows.push(['SENSOR_SAMPLE', row.created_at, '', '', '', '', '', '', '', '', '', row.soil_moisture, '', `Temperature ${row.temperature ?? ''} C; humidity ${row.humidity ?? ''}%`]));
    if (rows.length === 1) { toast('There are no farm records to export yet.', 'error'); return; }
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `farmvoice-farm-records-${localDateInputValue()}.csv`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function toast(message, type = '') {
    const region = $('toastRegion');
    if (!region) return;
    const item = document.createElement('div');
    item.className = `toast ${type}`.trim();
    item.textContent = message;
    region.appendChild(item);
    window.setTimeout(() => {
      item.classList.add('leaving');
      window.setTimeout(() => item.remove(), 220);
    }, 4200);
  }

  async function request(path, options = {}) {
    const base = apiBase();
    if (!base) throw new Error('API URL is not configured. Open the connection settings first.');
    const headers = new Headers(options.headers || {});
    let body = options.body;
    if (body && !(body instanceof FormData) && typeof body !== 'string') {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(body);
    }
    if (state.token && options.authorized) headers.set('Authorization', `Bearer ${state.token}`);
    if (options.deviceKey) headers.set('X-Device-Key', options.deviceKey);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), options.timeout || 9000);
    try {
      const response = await fetch(`${base}${path}`, {
        method: options.method || 'GET', headers, body, signal: controller.signal,
        cache: 'no-store', credentials: 'omit'
      });
      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json() : { error: await response.text() };
      if (!response.ok) {
        const error = new Error(data.error || `Request failed (${response.status})`);
        error.status = response.status;
        error.data = data;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The API request timed out. Check your connection and try again.');
      if (error instanceof TypeError) throw new Error('Could not reach the API. Check the URL, backend status and CORS configuration.');
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function isDeviceFresh() {
    if (state.serialConnected) {
      return Boolean(state.serialLastPacket && (Date.now() - state.serialLastPacket) <= staleAfter);
    }
    return state.deviceOnline;
  }

  function setConnectionState(mode, text) {
    const local = state.serialConnected;
    const connectedMode = local || mode === 'online';
    const chip = $('syncState');
    if (chip) {
      chip.classList.toggle('online', connectedMode);
      chip.classList.toggle('offline', !connectedMode && mode === 'offline');
    }
    setText('syncText', local ? 'LOCAL HARDWARE CONNECTED' : text);
    setText('sidebarConnectionTitle', local ? 'ESP32 connected locally' : mode === 'online' ? (state.deviceOnline ? 'ESP32 is reporting' : 'API connected') : mode === 'offline' ? 'Backend unavailable' : 'Device not connected');
    setText('sidebarConnectionText', local ? (isDeviceFresh() ? 'Serial data arriving from the field node' : 'Port open · waiting for sensor data') : mode === 'online' ? (state.deviceOnline ? 'ESP32 telemetry is fresh' : 'API online · waiting for device') : 'Waiting for field telemetry');
    const dot = $('sidebarDot');
    if (dot) dot.classList.toggle('online', local || (mode === 'online' && state.deviceOnline));
    setText('footerConnection', local ? 'Connected to local USB / Bluetooth serial hardware' : mode === 'online' ? (state.deviceOnline ? 'Connected to live field telemetry' : 'API connected · no fresh ESP32 packet') : 'Waiting for a backend connection');
  }

  function setDot(id, status) {
    const el = $(id);
    if (!el) return;
    el.classList.toggle('ok', status === true);
    el.classList.toggle('fail', status === false);
  }

  function statusLabel(id, label, status) {
    const el = $(id);
    if (!el) return;
    el.textContent = label;
    el.classList.toggle('ok', status === true);
    el.classList.toggle('bad', status === false);
  }

  function currentValues() {
    const t = (state.serialConnected && state.serialTelemetry) ? state.serialTelemetry : (state.telemetry || {});
    const soilSource = t.soil_moisture ?? t.soil;
    const soil = soilSource == null ? NaN : Number(soilSource);
    const temp = t.temperature == null ? NaN : Number(t.temperature);
    const hum = t.humidity == null ? NaN : Number(t.humidity);
    return {
      soil: Number.isFinite(soil) && soil >= 0 && soil <= 100 && t.soil_ok !== false ? soil : null,
      temp: Number.isFinite(temp) && temp >= -40 && temp <= 80 && t.dht_ok !== false ? temp : null,
      humidity: Number.isFinite(hum) && hum >= 0 && hum <= 100 && t.dht_ok !== false ? hum : null,
      soilOK: t.soil_ok === true,
      soilCalibrated: t.soil_calibrated === true && Number.isFinite(soil) && soil >= 0 && soil <= 100,
      dhtOK: t.dht_ok === true && Number.isFinite(temp) && Number.isFinite(hum)
    };
  }

  function renderMetrics() {
    const v = currentValues();
    const fresh = isDeviceFresh();
    const soilText = v.soil === null ? '—' : Math.round(v.soil).toString();
    const tempText = v.temp === null ? '—' : fmtNumber(v.temp, 1);
    const humText = v.humidity === null ? '—' : fmtNumber(v.humidity, 1);

    setText('soilValue', soilText); setText('soilValue2', soilText);
    setText('tempValue', tempText); setText('tempValue2', tempText);
    setText('humidityValue', humText); setText('humidityValue2', humText);
    setText('heroTemp', v.temp === null ? '— °C' : `${fmtNumber(v.temp, 1)} °C`);
    setText('heroHumidity', v.humidity === null ? '—%' : `${fmtNumber(v.humidity, 1)}%`);
    setText('heroDeviceState', fresh ? 'FIELD NODE · LIVE TELEMETRY' : state.apiOnline ? 'API ONLINE · WAITING FOR FIELD NODE' : 'AWAITING FIELD NODE');
    setText('overviewPumpState', state.pumpStateKnown ? (fresh ? (state.pumpState ? 'PUMP RUNNING' : 'PUMP OFF') : 'LAST STATE · STALE') : 'PUMP STATE UNKNOWN');
    setText('soilHint', v.soil === null ? (v.soilOK ? 'Moisture percentage unavailable' : 'No valid soil signal') : fresh ? 'Live moisture percentage' : `Last packet ${timeAgo(state.telemetryTime)}`);
    setText('chartCurrent', v.soil === null ? '—' : `${Math.round(v.soil)}%`);
    setText('pumpValue', state.pumpStateKnown ? (state.pumpState ? 'ON' : 'OFF') : '—');
    setText('pumpHint', state.pumpStateKnown ? (fresh ? 'ESP32 output state · live' : 'Last controller output · stale') : 'Awaiting controller status');
    setText('pumpStateLarge', state.pumpStateKnown ? (state.pumpState ? 'PUMP RUNNING' : 'PUMP OFF') : 'UNKNOWN');
    setText('pumpStateDetail', state.pumpStateKnown ? (fresh ? 'ESP32 driver output is reporting live. Water flow is not confirmed without a flow/current sensor.' : 'The last controller output state is stale. Wait for fresh telemetry.') : 'No recent pump output state received from the controller.');

    const controller = (state.serialConnected && state.serialTelemetry) ? state.serialTelemetry : (state.telemetry || {});
    const modeValue = String(controller.control_mode || '').toUpperCase();
    const manualOverride = controller.manual_override_active === true || modeValue.includes('MANUAL OVERRIDE');
    const autoEffective = controller.auto_mode === true || modeValue === 'AUTO';
    const controllerMode = manualOverride ? 'MANUAL OVERRIDE' : autoEffective ? 'AUTO MODE' : 'MANUAL MODE';
    setText('controllerModeText', fresh ? controllerMode : 'WAITING FOR ESP32');
    setText('controllerLocalText', 'ESP32 STANDALONE');
    setText('controllerAutoReason', fresh ? (controller.auto_block_reason || (autoEffective ? 'AUTO READY · SOIL THRESHOLDS ACTIVE' : 'MANUAL MODE SELECTED')) : 'WAITING FOR LIVE TELEMETRY');
    setText('controllerCalibrationText', controller.user_calibrated === true ? 'CUSTOM CALIBRATION' : controller.soil_calibrated === true ? 'DEFAULT SCALE ACTIVE' : 'SCALE NOT READY');
    setText('controllerCalibrationDetail', controller.user_calibrated === true ? 'CAL DRY and CAL WET saved' : 'Run CAL DRY + CAL WET for probe-specific accuracy');

    const soilChip = $('soilChip');
    if (soilChip) {
      soilChip.textContent = v.soil === null ? 'NO SIGNAL' : fresh ? 'LIVE' : 'STALE';
      soilChip.className = `metric-chip ${v.soil === null ? 'wait' : fresh ? 'good' : 'bad'}`;
    }
    const pumpChip = $('pumpChip');
    if (pumpChip) {
      pumpChip.textContent = !state.pumpStateKnown ? 'UNCONFIRMED' : fresh ? 'CONTROLLER REPORT' : 'STALE STATE';
      pumpChip.className = `metric-chip ${!state.pumpStateKnown ? 'wait' : fresh ? 'good' : 'bad'}`;
    }
    const pumpVisual = $('pumpVisual');
    if (pumpVisual) pumpVisual.classList.toggle('running', !!state.pumpState && fresh);
    const pumpLive = $('pumpLiveStatus');
    if (pumpLive) {
      pumpLive.classList.toggle('on', !!state.pumpState && fresh);
      pumpLive.innerHTML = `<i></i> ${!state.pumpStateKnown ? 'STATE UNKNOWN' : !fresh ? 'STATE STALE' : state.pumpState ? 'PUMP ACTIVE' : 'PUMP OFF'}`;
    }

    const soilWidth = v.soil === null ? 0 : Math.max(0, Math.min(100, v.soil));
    const humWidth = v.humidity === null ? 0 : Math.max(0, Math.min(100, v.humidity));
    ['soilGauge', 'soilRange'].forEach(id => { const el = $(id); if (el) el.style.width = `${soilWidth}%`; });
    ['humidityGauge', 'humidityRange'].forEach(id => { const el = $(id); if (el) el.style.width = `${humWidth}%`; });
    const tempGauge = $('tempGauge');
    if (tempGauge) tempGauge.style.width = v.temp === null ? '0%' : `${Math.max(0, Math.min(100, (v.temp / 50) * 100))}%`;
    const pumpGauge = $('pumpGauge');
    if (pumpGauge) pumpGauge.style.width = !state.pumpStateKnown || !fresh ? '0%' : state.pumpState ? '100%' : '0%';
    const soilPulse = $('monitorSoilPulse'); if (soilPulse) soilPulse.classList.toggle('live', fresh && v.soil !== null);
    setText('ringMoisture', v.soil === null ? '—%' : `${Math.round(v.soil)}%`);
    setText('irrigationAdvice', v.soil === null ? 'Waiting for field data' : v.soil < Number(state.settings.threshold || 35) ? 'Soil moisture is below the configured start threshold' : 'Soil moisture is above the configured start threshold');
    setText('irrigationDesc', v.soil === null ? 'The ESP32 continues automatic control locally. Connect the optional website bridge to view live readings.' : 'This comparison uses your saved threshold. It does not confirm that the crop needs water.');

    setText('contextSoil', v.soil === null ? '—' : `${Math.round(v.soil)}%`);
    setText('contextTemp', v.temp === null ? '—' : `${fmtNumber(v.temp, 1)} °C`);
    setText('contextHumidity', v.humidity === null ? '—' : `${fmtNumber(v.humidity, 1)}%`);

    const allDevices = [state.apiOnline || state.serialConnected, fresh, v.soilOK, v.dhtOK];
    const readyCount = allDevices.filter(Boolean).length;
    const percent = Math.round((readyCount / allDevices.length) * 100);
    setText('readinessValue', `${readyCount}/4`);
    const ring = $('readinessRing'); if (ring) ring.style.background = `conic-gradient(#8df35c ${percent * 3.6}deg,#1b3024 0deg)`;
    setText('readinessTitle', readyCount === 4 ? 'All signals healthy' : readyCount === 0 ? 'Waiting for signals' : `${readyCount} of 4 systems reporting`);
    setText('readinessText', readyCount === 4 ? 'Backend, controller and both sensors are reporting valid recent data.' : 'This is a connection checklist, not a crop-health score.');
    const statusRows = [
      ['statusApi', 'statusApiDot', state.apiOnline || state.serialConnected, state.serialConnected ? 'LOCAL BRIDGE' : state.apiOnline ? 'ONLINE' : 'OFFLINE'],
      ['statusEsp', 'statusEspDot', fresh, fresh ? 'ONLINE' : 'STALE / OFFLINE'],
      ['statusSoil', 'statusSoilDot', v.soilOK && v.soilCalibrated, !v.soilOK ? 'SIGNAL ERROR' : v.soilCalibrated ? 'CALIBRATED' : 'CALIBRATION REQUIRED'],
      ['statusDht', 'statusDhtDot', v.dhtOK, v.dhtOK ? 'VALID' : 'WAITING / ERROR']
    ];
    statusRows.forEach(([labelId, dotId, ok, text]) => { setText(labelId, text); setDot(dotId, ok); });
    statusLabel('soilState', !v.soilOK ? 'ERROR / WAITING' : v.soilCalibrated ? 'VALID' : 'CALIBRATE', v.soilOK && v.soilCalibrated);
    statusLabel('dhtState', v.dhtOK ? 'VALID' : 'WAITING', v.dhtOK);
    statusLabel('controllerState', fresh ? 'ONLINE' : 'OFFLINE', fresh);
    setText('espStatus', fresh ? 'ONLINE' : 'NOT CONNECTED');
    setText('soilStatus', v.soilOK ? 'VALID' : 'WAITING');
    setText('dhtStatus', v.dhtOK ? 'VALID' : 'WAITING');
    setText('lastUpdate', state.telemetryTime ? `${fullTime(state.telemetryTime)} · ${timeAgo(state.telemetryTime)}` : 'No live packet');
    setText('monitorLastPacket', state.telemetryTime ? `${timeAgo(state.telemetryTime)} · ${fullTime(state.telemetryTime)}` : 'No packet received');
    setText('heroDeviceState', fresh ? 'FIELD NODE · LIVE TELEMETRY' : state.apiOnline ? 'API ONLINE · WAITING FOR FIELD NODE' : 'AWAITING FIELD NODE');
    setText('sidebarConnectionTitle', state.apiOnline ? (state.serialConnected ? 'ESP32 connected locally' : fresh ? 'ESP32 is reporting' : 'API connected') : 'Device not connected');
    setText('sidebarConnectionText', state.serialConnected ? (fresh ? 'Serial readings arriving' : 'Port open · waiting for data') : fresh ? `Updated ${timeAgo(state.telemetryTime)}` : 'Waiting for field telemetry');
    const sideDot = $('sidebarDot'); if (sideDot) sideDot.classList.toggle('online', fresh);
    setText('aboutIoTStatus', state.serialConnected ? 'LOCAL SERIAL DEVICE CONNECTED' : fresh ? 'ESP32 DEVICE REPORTING' : 'DEVICE NOT CONNECTED');
    window.FarmVoiceWeather?.setFarmContext({ cropRecords: state.cropRecords, sensorRows: chartRows() });

    const monitorBanner = $('monitorBanner');
    if (monitorBanner) {
      const title = state.serialConnected ? (fresh ? 'Live serial telemetry received' : 'Serial port open · waiting for sensor readings') : !apiBase() ? 'ESP32 not connected' : !state.apiOnline ? 'Optional cloud API unavailable' : fresh ? 'Live controller telemetry received' : 'API is online · ESP32 is not reporting';
      const message = state.serialConnected ? 'Readings are coming directly from the ESP32 over USB / Bluetooth serial. The ESP32 will keep running locally if you disconnect this website.' : !apiBase() ? 'Connect your ESP32 on the Connect Hardware page for live readings. A cloud API is not required for irrigation control.' : !state.apiOnline ? 'Check the optional API URL if you use cloud history or remote services. Local ESP32 control is independent.' : fresh ? `Last device packet received ${timeAgo(state.telemetryTime)}. The readings below are sourced from the API.` : 'No fresh device packet has arrived. Connect the ESP32 locally or check the optional API device feed.';
      setText('monitorConnectionTitle', title); setText('monitorConnectionText', message);
    }
    const connMode = state.apiOnline ? 'online' : apiBase() ? 'offline' : 'idle';
    setConnectionState(connMode, state.apiOnline ? (fresh ? 'FIELD ONLINE' : 'API CONNECTED') : apiBase() ? 'API OFFLINE' : 'API NOT SET');
    const controlsUnavailable = !state.serialConnected;
    const pumpOn = $('pumpOn'); if (pumpOn) { pumpOn.disabled = controlsUnavailable; pumpOn.title = controlsUnavailable ? 'Connect the ESP32 COM port to send a website command. Local AUTO keeps running.' : 'Manual ON override for 10 seconds, then AUTO resumes locally.'; }
    const pumpOff = $('pumpOff'); if (pumpOff) { pumpOff.disabled = controlsUnavailable; pumpOff.title = controlsUnavailable ? 'Connect the ESP32 COM port to send a website command.' : 'Manual OFF override for 10 seconds, then AUTO resumes locally.'; }
    ['autoMode', 'threshold', 'stopThreshold', 'saveIrrigation'].forEach(id => { const el = $(id); if (el) el.disabled = controlsUnavailable; });
  }

  function drawChart(canvasId, points, emptyId) {
    const canvas = $(canvasId);
    const empty = $(emptyId);
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(280, rect.width || canvas.parentElement?.clientWidth || 280);
    const height = Math.max(140, rect.height || canvas.parentElement?.clientHeight || 180);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const valid = (points || []).filter(p => Number.isFinite(Number(p.value)) && Number(p.value) >= 0 && Number(p.value) <= 100);
    if (valid.length < 2) { if (empty) empty.hidden = false; return; }
    if (empty) empty.hidden = true;
    const pad = { top: 12, right: 12, bottom: 25, left: 30 };
    const graphW = width - pad.left - pad.right, graphH = height - pad.top - pad.bottom;
    const y = value => pad.top + graphH - (Number(value) / 100) * graphH;
    const x = index => pad.left + (index / (valid.length - 1)) * graphW;
    ctx.font = '8px DM Sans, sans-serif'; ctx.fillStyle = '#7f8c7f'; ctx.strokeStyle = 'rgba(220,232,214,.09)'; ctx.lineWidth = 1;
    [0, 25, 50, 75, 100].forEach(value => {
      const yy = y(value); ctx.beginPath(); ctx.moveTo(pad.left, yy); ctx.lineTo(width - pad.right, yy); ctx.stroke();
      ctx.fillText(String(value), 5, yy + 3);
    });
    const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + graphH);
    gradient.addColorStop(0, 'rgba(185,217,138,.24)'); gradient.addColorStop(1, 'rgba(185,217,138,0)');
    ctx.beginPath(); valid.forEach((p,i)=>{const xx=x(i), yy=y(p.value); if(i===0)ctx.moveTo(xx,yy);else ctx.lineTo(xx,yy);});
    ctx.lineTo(x(valid.length-1), pad.top+graphH); ctx.lineTo(x(0), pad.top+graphH); ctx.closePath(); ctx.fillStyle=gradient; ctx.fill();
    ctx.beginPath(); valid.forEach((p,i)=>{const xx=x(i), yy=y(p.value); if(i===0)ctx.moveTo(xx,yy);else ctx.lineTo(xx,yy);});
    ctx.strokeStyle='#b9d98a'; ctx.lineWidth=2.1; ctx.lineJoin='round'; ctx.lineCap='round'; ctx.stroke();
    const last = valid[valid.length-1]; const lx=x(valid.length-1), ly=y(last.value);
    ctx.beginPath(); ctx.arc(lx,ly,4,0,Math.PI*2); ctx.fillStyle='#eaf2df'; ctx.fill(); ctx.lineWidth=2; ctx.strokeStyle='#b9d98a'; ctx.stroke();
    ctx.fillStyle='#7f8c7f';
    const firstTime = valid[0].time, lastTime = valid[valid.length-1].time;
    ctx.fillText(firstTime ? firstTime.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : 'Oldest', pad.left, height-6);
    const endLabel = lastTime ? lastTime.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : 'Latest';
    ctx.fillText(endLabel, Math.max(pad.left, width-pad.right-39), height-6);
  }

  function drawFarmIntelligenceChart(canvasId, rows, emptyId) {
    const canvas = $(canvasId);
    const empty = $(emptyId);
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(260, rect.width || canvas.parentElement?.clientWidth || 260);
    const height = Math.max(100, rect.height || canvas.parentElement?.clientHeight || 130);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const source = Array.isArray(rows) ? rows.slice().reverse() : [];
    const series = [
      { key: 'soil_moisture', color: '#8df35c', scale: value => value },
      { key: 'temperature', color: '#f1b94f', scale: value => value / 40 * 100 },
      { key: 'humidity', color: '#45c8ec', scale: value => value }
    ];
    const pad = { top: 8, right: 8, bottom: 18, left: 3 };
    const graphW = width - pad.left - pad.right;
    const graphH = height - pad.top - pad.bottom;
    if (source.length < 2) {
      if (empty) empty.hidden = false;
      return;
    }
    let drawn = 0;
    series.forEach(item => {
      const values = source.map(row => {
        const raw = row[item.key];
        const val = raw == null ? NaN : Number(raw);
        const sensorFlagInvalid = item.key === 'soil_moisture'
          ? row.soil_ok === false
          : row.dht_ok === false;
        const valid = !sensorFlagInvalid && Number.isFinite(val) && (item.key === 'temperature' ? val >= -40 && val <= 80 : val >= 0 && val <= 100);
        return { value: valid ? Math.max(0, Math.min(100, item.scale(val))) : NaN };
      });
      const valid = values.map((point, index) => ({...point,index})).filter(point => Number.isFinite(point.value));
      if (valid.length < 2) return;
      drawn++;
      const x = index => pad.left + (index / Math.max(1, source.length - 1)) * graphW;
      const y = value => pad.top + graphH - (value / 100) * graphH;
      const fill = ctx.createLinearGradient(0, pad.top, 0, pad.top + graphH);
      fill.addColorStop(0, item.color + '35');
      fill.addColorStop(1, item.color + '00');
      ctx.beginPath();
      valid.forEach((point, index) => {
        const px = x(point.index), py = y(point.value);
        if (index === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      const lastPoint = valid[valid.length - 1];
      const firstPoint = valid[0];
      ctx.lineTo(x(lastPoint.index), pad.top + graphH);
      ctx.lineTo(x(firstPoint.index), pad.top + graphH);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.beginPath();
      valid.forEach((point, index) => {
        const px = x(point.index), py = y(point.value);
        if (index === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = item.color + '55';
      ctx.shadowBlur = 5;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(x(lastPoint.index), y(lastPoint.value), 2.8, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();
      ctx.strokeStyle = '#07150e';
      ctx.lineWidth = 1;
      ctx.stroke();
    });
    if (empty) empty.hidden = drawn > 0;
    if (!drawn) return;
    ctx.font = '7px DM Sans, sans-serif';
    ctx.fillStyle = 'rgba(190,211,190,.78)';
    const formatTime = row => {
      const stamp = new Date(row.created_at || row.timestamp);
      return Number.isNaN(stamp.getTime()) ? '' : stamp.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
    };
    const firstLabel = formatTime(source[0]);
    const lastLabel = formatTime(source[source.length - 1]);
    if (firstLabel) ctx.fillText(firstLabel, 1, height - 3);
    if (lastLabel) ctx.fillText(lastLabel, Math.max(4, width - ctx.measureText(lastLabel).width - 2), height - 3);
  }

  function chartRows() {
    return state.serialConnected ? state.serialHistory : state.history;
  }

  function chartPoints() {
    return chartRows().slice().reverse().map(row => ({
      value: Number(row.soil_moisture),
      time: new Date(row.created_at || row.timestamp)
    })).filter(point => Number.isFinite(point.value) && !Number.isNaN(point.time.getTime()));
  }

  function renderCharts() {
    const points = chartPoints();
    drawFarmIntelligenceChart('overviewChart', chartRows().slice(0, 24), 'chartEmpty');
    drawChart('monitorChart', points, 'monitorChartEmpty');
    setText('historyCount', `${chartRows().length} records`);
    setText('historyTotal', String(chartRows().length));
    const latest = chartRows()[0];
    setText('historyLast', latest ? timeAgo(new Date(latest.created_at)) : '—');
    setText('historySource', state.serialConnected ? 'Local serial session' : state.apiOnline ? 'Farm Voice API' : 'Offline');
  }

  function renderHistoryTable() {
    const tbody = $('sensorHistory');
    if (!tbody) return;
    const rows = chartRows();
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">No sensor records received yet.</td></tr>';
      return;
    }
    tbody.replaceChildren();
    rows.slice(0, 100).forEach(row => {
      const tr = document.createElement('tr');
      const stamp = new Date(row.created_at);
      const values = [
        Number.isNaN(stamp.getTime()) ? '—' : fullTime(stamp),
        row.soil_ok && row.soil_moisture != null ? `${Math.round(Number(row.soil_moisture))}%` : '—',
        row.dht_ok && row.temperature != null ? `${fmtNumber(row.temperature)} °C` : '—',
        row.dht_ok && row.humidity != null ? `${fmtNumber(row.humidity)}%` : '—',
        row.soil_ok && row.dht_ok ? 'VALID' : 'CHECK'
      ];
      values.forEach((value, index) => {
        const td = document.createElement('td'); td.textContent = value;
        if (index === 4) td.className = value === 'VALID' ? 'table-ok' : 'table-error';
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  function renderPumpHistory() {
    const tbody = $('pumpHistory');
    if (!tbody) return;
    if (!state.token) {
      setText('pumpHistoryAccess', 'Cloud history requires a configured backend session.');
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Local pump commands are shown in the Connect Hardware serial console.</td></tr>'; 
      return;
    }
    setText('pumpHistoryAccess', `${state.pumpHistory.length} recent commands`);
    if (!state.pumpHistory.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">No pump commands have been recorded.</td></tr>';
      return;
    }
    tbody.replaceChildren();
    state.pumpHistory.forEach(row => {
      const tr = document.createElement('tr');
      const stamp = new Date(row.created_at);
      const stateText = row.state ? 'PUMP ON' : 'PUMP OFF';
      const result = String(row.status || 'queued').toUpperCase();
      [String(row.id), Number.isNaN(stamp.getTime()) ? '—' : fullTime(stamp), String(row.mode || 'manual').toUpperCase(), stateText, result].forEach((value, index) => {
        const td = document.createElement('td'); td.textContent = value;
        if (index === 4) td.className = result === 'APPLIED' ? 'table-ok' : result === 'REJECTED' ? 'table-error' : '';
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  function renderSettings(settings) {
    if (!settings) return;
    state.settings = {
      auto_enabled: Boolean(settings.auto_enabled),
      threshold: Number(settings.threshold ?? 30),
      stop_threshold: Number(settings.stop_threshold ?? 80)
    };
    $('autoMode').checked = state.settings.auto_enabled;
    setText('overviewAutoLabel', state.settings.auto_enabled ? 'AUTOMATION ENABLED' : 'AUTOMATION OFF');
    const autoLabel = $('overviewAutoLabel');
    if (autoLabel) autoLabel.classList.toggle('enabled', state.settings.auto_enabled);
    $('threshold').value = String(state.settings.threshold);
    setText('thresholdValue', `${state.settings.threshold}%`);
    $('stopThreshold').value = String(state.settings.stop_threshold);
    setText('stopThresholdValue', `${state.settings.stop_threshold}%`);
    setText('settingsFeedback', state.settings.auto_enabled
      ? 'Stored policy is enabled locally on the ESP32. Website connection is optional.'
      : 'Automatic irrigation is disabled. Send AUTO ON to resume it.');
  }

  async function pollAPI({ quiet = true } = {}) {
    if (state.pollBusy) return;
    const base = apiBase();
    if (!base) {
      state.apiOnline = false;
      if (!state.serialConnected) {
        state.deviceOnline = false;
        state.telemetry = null; state.telemetryTime = null; state.history = [];
      }
      renderMetrics(); renderCharts(); renderHistoryTable(); renderPumpHistory();
      setConnectionState('idle', 'DEVICE NOT CONNECTED');
      return;
    }
    state.pollBusy = true;
    try {
      const health = await request('/api/health', { timeout: 6000 });
      state.apiOnline = Boolean(health.ok);
      setText('hardwareCloudStatus', state.apiOnline ? 'Cloud API connected' : 'API health check failed');
      setText('hardwareCloudDetail', apiBase());
      const limit = Number($('historyLimit')?.value || 24);
      const [status, history] = await Promise.all([
        request('/api/status'),
        request(`/api/history?limit=${limit}`).catch(() => ({ items: [] }))
      ]);
      let pumpHistory = { items: [] };
      if (state.token) {
        try {
          pumpHistory = await request('/api/pump/history?limit=25', { authorized: true });
        } catch (authError) {
          if (authError.status === 401 || authError.status === 403) {
            state.token = ''; sessionStorage.removeItem(TOKEN_KEY);
          }
        }
      }
      if (!state.serialConnected) {
        state.telemetry = status.telemetry || null;
        if (state.telemetry) {
          const apiStamp = state.telemetry.timestamp ? new Date(state.telemetry.timestamp) : new Date();
          if (!Number.isNaN(apiStamp.getTime())) captureIrrigationTelemetry(state.telemetry, apiStamp);
        }
        state.pumpStateKnown = Boolean(status.telemetry && typeof status.telemetry.pump_state === 'boolean');
        state.pumpState = state.pumpStateKnown ? Boolean(status.telemetry.pump_state) : null;
        const rawStamp = status.telemetry?.timestamp;
        state.telemetryTime = rawStamp ? new Date(rawStamp) : null;
        state.deviceOnline = Boolean(state.telemetryTime && !Number.isNaN(state.telemetryTime.getTime()) && (Date.now() - state.telemetryTime.getTime()) <= staleAfter);
        state.history = Array.isArray(history.items) ? history.items : [];
      }
      state.pumpHistory = Array.isArray(pumpHistory.items) ? pumpHistory.items : [];
      // Local ESP32 telemetry/settings are authoritative whenever the COM link is open.
      // Do not let an optional cloud API overwrite the controller's AUTO state.
      if (!state.serialConnected) renderSettings(status.settings);
      state.lastPoll = new Date();
      renderMetrics(); renderCharts(); renderHistoryTable(); renderPumpHistory();
      if (!quiet) toast(state.deviceOnline ? 'Live field telemetry refreshed.' : 'API connected. Waiting for fresh ESP32 telemetry.', state.deviceOnline ? 'success' : '');
    } catch (error) {
      state.apiOnline = false; setText('hardwareCloudStatus', apiBase() ? 'API unreachable' : 'API not configured');
      setText('hardwareCloudDetail', apiBase() || 'Configure the deployed Flask API for mobile and remote monitoring.');
      if (!state.serialConnected) state.deviceOnline = false;
      renderMetrics(); setConnectionState('offline', 'API OFFLINE');
      if (!quiet) toast(error.message, 'error');
    } finally {
      state.pollBusy = false;
    }
  }

  function setPage(page, updateHash = true) {
    if (!PAGE_NAMES[page]) page = 'overview';
    if (state.page === 'crop' && page !== 'crop') window.FarmVoiceCropDoctor?.stopCamera({ keepPhoto: true });
    state.page = page;
    document.querySelectorAll('.page').forEach(section => section.classList.toggle('active', section.id === `page-${page}`));
    document.querySelectorAll('[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
    setText('breadcrumbPage', PAGE_NAMES[page]);
    if (updateHash && location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
    closeMobileNav();
    if (page === 'history') { renderHistoryTable(); renderCharts(); renderRecordsWorkspace(); setRecordTab(state.recordTab); }
    if (page === 'weather') { window.FarmVoiceWeather?.setFarmContext({ cropRecords: state.cropRecords, sensorRows: chartRows() }); window.FarmVoiceWeather?.onPageOpen(); }
    if (page === 'hardware') refreshHardwarePorts();
    if (page === 'crop') window.FarmVoiceCropDoctor?.reload?.();
    window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function openMobileNav() {
    $('sidebar').classList.add('open'); $('mobileScrim').classList.add('visible');
    $('mobileMenu').setAttribute('aria-expanded', 'true');
  }
  function closeMobileNav() {
    $('sidebar').classList.remove('open'); $('mobileScrim').classList.remove('visible');
    $('mobileMenu').setAttribute('aria-expanded', 'false');
  }

  function openConnectionDialog() {
    $('apiBaseInput').value = apiBase();
    const dialog = $('connectionDialog');
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  }
  function closeConnectionDialog() {
    const dialog = $('connectionDialog');
    if (typeof dialog.close === 'function') dialog.close(); else dialog.removeAttribute('open');
  }
  function normalizeApiUrl(raw) {
    const value = raw.trim().replace(/\/$/, '');
    if (!value) return '';
    let url;
    try { url = new URL(value); } catch { throw new Error('Enter a valid full URL, including https://'); }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Use HTTPS for a deployed API. HTTP is allowed only for localhost testing.');
    if (url.username || url.password) throw new Error('Do not include credentials in the API URL.');
    return url.origin + url.pathname.replace(/\/$/, '');
  }

  async function sendPumpCommand(on) {
    if (state.serialConnected) {
      const sent = await sendHardwareCommand(on ? 'PUMP ON' : 'PUMP OFF');
      if (sent) {
        // Manual ON/OFF is a 10-second override. AUTO remains armed and the
        // ESP32 timer resumes it locally even if this page disconnects.
        state.settings.auto_enabled = true;
        const autoSwitch = $('autoMode'); if (autoSwitch) autoSwitch.checked = true;
        setText('overviewAutoLabel', 'AUTOMATION ENABLED');
        setText('pumpCommandNote', on
          ? 'Manual ON override is active for 10 seconds. AUTO then resumes automatically, even if the website is disconnected.'
          : 'Manual OFF override is active for 10 seconds. AUTO then resumes automatically; if soil is at/below the start threshold, the pump will turn ON.');
      }
      return;
    }
    toast('Connect the ESP32 on the Hardware page to send a website command. Local AUTO and BOOT-button control continue without the website.', 'error');
  }

  async function saveIrrigationSettings() {
    const auto = $('autoMode').checked;
    const payload = {
      auto_enabled: auto,
      threshold: Number($('threshold').value),
      stop_threshold: Number($('stopThreshold').value)
    };
    if (state.serialConnected) {
      try {
        if (payload.stop_threshold <= payload.threshold + 4) {
          toast('Stop threshold must be at least 5 percentage points above the start threshold.', 'error');
          return;
        }
        const commands = [
          `soilMoistureThreshold:${payload.threshold}<start>,${payload.stop_threshold}<stop>`
        ];
        for (const command of commands) {
          const sent = await sendHardwareCommand(command);
          if (!sent) throw new Error(`Could not transmit ${command}. Check the serial console and reconnect if needed.`);
        }
        state.settings = { ...payload, auto_enabled: Boolean(state.serialTelemetry?.auto_enabled ?? state.settings.auto_enabled) };
        setText('settingsFeedback', `Soil start/stop thresholds sent to ESP32 at ${new Date().toLocaleTimeString()}. The ESP32 stores these locally.`);
        toast('Irrigation settings sent to the ESP32.', 'success');
        return;
      } catch (error) {
        setText('settingsFeedback', error.message);
        toast(`Device settings were not fully applied: ${error.message}`, 'error');
        return;
      }
    }
    toast('Connect the ESP32 on the Hardware page to change thresholds. The saved local AUTO policy continues while disconnected.', 'error');
  }

  // Camera capture and Crop Doctor submission are owned by crop-doctor.js.
  // Keep the dashboard script focused on page navigation, farm context and chat.

  function appendChatMessage(text, role, meta = '') {
    const row = document.createElement('div'); row.className = `chat-message ${role}`;
    const bubble = document.createElement('div'); bubble.className = 'chat-bubble';
    const p = document.createElement('p'); p.textContent = text; p.style.margin = '0'; bubble.appendChild(p);
    if (meta) { const small = document.createElement('small'); small.textContent = meta; bubble.appendChild(small); }
    row.appendChild(bubble); $('chatMessages').appendChild(row); $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
    return row;
  }

  function appendChatTyping() {
    const row = document.createElement('div'); row.className = 'chat-message bot assistant-typing';
    row.setAttribute('aria-label', 'Searching the local field guide');
    const bubble = document.createElement('div'); bubble.className = 'chat-bubble';
    const label = document.createElement('span'); label.className = 'typing-label'; label.textContent = 'Reviewing the field guide';
    const dots = document.createElement('span'); dots.className = 'typing-dots'; dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i></i><i></i><i></i>';
    bubble.append(label, dots); row.appendChild(bubble); $('chatMessages').appendChild(row);
    $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
    return row;
  }

  function setAssistantStatus(message) {
    const node = $('assistantStatus');
    if (!node) return;
    const dot = node.querySelector('i');
    node.textContent = '';
    if (dot) node.appendChild(dot);
    node.appendChild(document.createTextNode(` ${message}`));
  }

  function buildLocalAssistantContext() {
    const values = currentValues();
    const fresh = isDeviceFresh();
    const readScopedJson = key => {
      try { return JSON.parse(localStorage.getItem(accountStorageKey(key)) || 'null'); }
      catch (_) { return null; }
    };
    const weatherCache = readScopedJson('farmvoice_weather_cache_v1');
    const weather = weatherCache?.weather || weatherCache || {};
    const currentWeather = weather?.current || {};
    const weatherStamp = weatherCache?.fetchedAt || weatherCache?.fetched_at || null;
    const weatherAge = weatherStamp ? Date.now() - new Date(weatherStamp).getTime() : Infinity;
    const weatherFresh = Number.isFinite(weatherAge) && weatherAge >= 0 && weatherAge <= 48 * 60 * 60 * 1000;
    const cycles = Array.isArray(state.wateringCycles) ? state.wateringCycles : [];
    const weekAgo = Date.now() - 7 * 86400000;
    const wateringCycles7d = cycles.length ? cycles.filter(item => {
      const d = new Date(item.started_at || item.ended_at || '');
      return !Number.isNaN(d.getTime()) && d.getTime() >= weekAgo;
    }).length : null;
    const profile = window.FarmVoiceAuth?.getSession?.()?.profile || {};
    return {
      sensorFresh: Boolean(fresh),
      soilPercent: fresh ? values.soil : null,
      sensorTemperatureC: fresh ? values.temp : null,
      sensorHumidityPercent: fresh ? values.humidity : null,
      temperatureC: weatherFresh && Number.isFinite(Number(currentWeather.temperature_2m))
        ? Number(currentWeather.temperature_2m) : (fresh ? values.temp : null),
      humidityPercent: weatherFresh && Number.isFinite(Number(currentWeather.relative_humidity_2m))
        ? Number(currentWeather.relative_humidity_2m) : (fresh ? values.humidity : null),
      soilCalibrated: fresh && values.soilCalibrated,
      wateringCycles7d,
      weatherFresh,
      temperatureWeatherC: weatherFresh && Number.isFinite(Number(currentWeather.temperature_2m)) ? Number(currentWeather.temperature_2m) : null,
      humidityWeatherPercent: weatherFresh && Number.isFinite(Number(currentWeather.relative_humidity_2m)) ? Number(currentWeather.relative_humidity_2m) : null,
      rainMm: weatherFresh && Number.isFinite(Number(currentWeather.precipitation)) ? Number(currentWeather.precipitation) : null,
      farmName: profile.farm_name || profile.organisation || null,
      region: profile.region || null,
      savedCropRecords: state.cropRecords.length
    };
  }

  async function sendChat(text) {
    if (state.chatBusy) return;
    const question = String(text || '').trim();
    if (!question) return;
    appendChatMessage(question, 'user', 'YOU');
    state.chatBusy = true;
    $('sendChat').disabled = true;
    setAssistantStatus('Matching question to local topics');
    const typing = appendChatTyping();
    try {
      // These stages correspond to real local work: topic lookup and context snapshot.
      await new Promise(resolve => window.setTimeout(resolve, 140));
      const context = buildLocalAssistantContext();
      setAssistantStatus('Checking available farm readings');
      await new Promise(resolve => window.setTimeout(resolve, 140));
      const result = window.FarmVoiceAssistant?.getAnswer(question, context) || {
        matched: false,
        topic: 'Guide unavailable',
        reply: 'The local field guide could not be loaded. Refresh Farm Voice and try again.'
      };
      typing.remove();
      appendChatMessage(result.reply, 'bot', result.matched ? `LOCAL FIELD GUIDE · ${result.topic.toUpperCase()}` : 'LOCAL GUIDE · NO TOPIC MATCH');
      setAssistantStatus(result.matched ? 'Local field guide ready' : 'No matching guide topic');
    } catch (error) {
      typing.remove();
      appendChatMessage(`The local guide could not complete this response: ${error.message}`, 'bot', 'LOCAL GUIDE ERROR');
      setAssistantStatus('Local guide error');
    } finally {
      state.chatBusy = false;
      $('sendChat').disabled = false;
    }
  }

  function exportCsv() {
    if (!state.history.length) { toast('There are no saved telemetry records to export.', 'error'); return; }
    const headers = ['created_at','soil_moisture','temperature','humidity','soil_ok','dht_ok','pump_state'];
    const rows = [headers, ...state.history.map(item => headers.map(key => item[key] ?? ''))];
    const csv = rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `farmvoice-telemetry-${new Date().toISOString().slice(0,10)}.csv`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Navigation
  document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => setPage(button.dataset.page)));
  document.querySelectorAll('[data-page-link]').forEach(link => link.addEventListener('click', event => { event.preventDefault(); setPage(link.dataset.pageLink); }));
  document.querySelectorAll('[data-go]').forEach(button => button.addEventListener('click', () => setPage(button.dataset.go)));
  $('mobileMenu').addEventListener('click', () => $('sidebar').classList.contains('open') ? closeMobileNav() : openMobileNav());
  $('mobileScrim').addEventListener('click', closeMobileNav);
  $('mobileMore').addEventListener('click', openMobileNav);
  $('sidebarSettings').addEventListener('click', openConnectionDialog);
  $('sidebarConnectionTitle')?.closest('.connection-card')?.addEventListener('click', () => setPage('hardware'));
  $('sidebarConnectionTitle')?.closest('.connection-card')?.setAttribute('role', 'button');
  $('sidebarConnectionTitle')?.closest('.connection-card')?.setAttribute('tabindex', '0');
  $('sidebarConnectionTitle')?.closest('.connection-card')?.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setPage('hardware'); } });
  const globalSearch = $('globalSearch');
  if (globalSearch) {
    globalSearch.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      const query = globalSearch.value.trim().toLowerCase();
      const routes = [
        ['weather', ['weather','forecast','crop suggestion','crop planning','season','seasonal crop','rain forecast','weather prediction']],
        ['history', ['crop history','irrigation history','watering cycle','sensor log','history','report','analytics','records']],
        ['crop', ['crop','leaf','disease','camera','plant','scan']],
        ['assistant', ['assistant','ai','fertilizer','pest','advice','question']],
        ['monitoring', ['sensor','soil','temperature','humidity','telemetry','monitor']],
        ['hardware', ['hardware','com','port','serial','bluetooth','connect device','esp32']],
        ['irrigation', ['water','pump','irrigation','moisture']],
        ['about', ['about','settings','platform']]
      ];
      const match = routes.find(([, words]) => words.some(word => query.includes(word)));
      if (match) setPage(match[0]);
      else if (query) toast('No matching Farm Voice section. Try crop, camera, sensors or irrigation.');
      globalSearch.blur();
    });
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); globalSearch.focus(); }
      if (event.key === 'Escape' && document.activeElement === globalSearch) globalSearch.blur();
    });
  }
  window.addEventListener('hashchange', () => setPage(location.hash.slice(1), false));

  // API configuration and polling
  $('connectBackend').addEventListener('click', openConnectionDialog);
  $('monitorConfigure').addEventListener('click', openConnectionDialog);
  $('saveApiUrl').addEventListener('click', async () => {
    try {
      const normalized = normalizeApiUrl($('apiBaseInput').value);
      if (normalized) localStorage.setItem(STORAGE_API_KEY, normalized); else localStorage.removeItem(STORAGE_API_KEY);
      closeConnectionDialog();
      setText('hardwareCloudStatus', normalized ? 'API URL saved · testing…' : 'API not configured');
      setText('hardwareCloudDetail', normalized || 'Configure the deployed Flask API for mobile and remote monitoring.');
      await pollAPI({ quiet: false });
      if (state.apiOnline) setText('hardwareCloudStatus', 'Cloud API connected');
    } catch (error) { toast(error.message, 'error'); }
  });
  $('clearApiUrl').addEventListener('click', () => { localStorage.removeItem(STORAGE_API_KEY); $('apiBaseInput').value = ''; setText('hardwareCloudStatus', 'API not configured'); setText('hardwareCloudDetail', 'Configure the deployed Flask API for mobile and remote monitoring.'); pollAPI(); toast('API URL cleared.'); });
  $('refreshButton').addEventListener('click', async () => {
    $('refreshButton').classList.add('spinning');
    await pollAPI({ quiet: false });
    $('refreshButton').classList.remove('spinning');
  });
  $('historyLimit').addEventListener('change', () => pollAPI());
  $('reloadHistory').addEventListener('click', () => pollAPI({ quiet: false }));
  window.setInterval(() => pollAPI({ quiet: true }), pollInterval);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollAPI({ quiet: true }); });

  // Local Windows hardware bridge (pySerial). The dashboard is served by the
  // companion at http://127.0.0.1:8766; this avoids browser COM chooser quirks.
  const localHost = ['127.0.0.1', 'localhost'].includes(location.hostname);
  const localApiRoot = '/local-api';

  function serialSupported() { return localHost; }

  function serialUnavailableReason() {
    if (!localHost) return 'Direct USB / Bluetooth Classic COM access requires the Windows companion app. Extract the project, run start_windows.bat, then open http://127.0.0.1:8766.';
    return 'Local hardware agent is available on this page. Scan for Windows COM ports.';
  }

  async function localRequest(path, options = {}) {
    if (!localHost) throw new Error(serialUnavailableReason());
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), options.timeout || 2500);
    try {
      const headers = {};
      if (options.body) headers['Content-Type'] = 'application/json';
      const response = await fetch(`${localApiRoot}${path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || data.message || `Local hardware service returned HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The local hardware agent timed out. Check that its terminal window is still running.');
      if (error instanceof TypeError) throw new Error('Cannot reach the local hardware agent. Run start_windows.bat and open Farm Voice at http://127.0.0.1:8766.');
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function setHardwareStatus(message, mode = '') {
    const status = $('hardwareConnectStatus');
    if (status) {
      status.className = `hardware-status-message ${mode}`.trim();
      const messageNode = status.querySelector('span');
      if (messageNode) messageNode.textContent = message;
    }
    const pill = $('hardwareStatePill');
    if (pill) {
      pill.classList.toggle('connected', state.serialConnected);
      pill.innerHTML = `<i></i> ${state.serialConnected ? 'PORT OPEN' : 'NOT CONNECTED'}`;
    }
    setText('hardwareConsoleState', state.serialConnected ? 'PORT OPEN' : 'PORT CLOSED');
    const connect = $('connectHardware');
    const disconnect = $('disconnectHardware');
    const portSelect = $('hardwarePortSelect');
    const hasPortSelection = Boolean(portSelect && portSelect.value);
    if (connect) {
      connect.hidden = state.serialConnected;
      connect.disabled = !state.serialConnected && !hasPortSelection;
      connect.title = hasPortSelection ? 'Open the selected Windows COM port' : 'Select a detected COM port first';
    }
    if (disconnect) disconnect.hidden = !state.serialConnected;
    if (portSelect) portSelect.disabled = state.serialConnected;
    document.querySelectorAll('[data-serial-command]').forEach(button => {
      button.disabled = !state.serialConnected;
      button.title = button.disabled ? 'Connect the ESP32 COM port first.' : '';
    });
    const commandInput = $('hardwareCommandInput');
    const commandButton = $('sendHardwareCommand');
    if (commandInput) commandInput.disabled = !state.serialConnected;
    if (commandButton) commandButton.disabled = !state.serialConnected;
    const badge = $('hardwareBrowserSupport');
    if (badge) {
      badge.textContent = !localHost ? 'LOCAL APP REQUIRED' : state.localBridgeAvailable ? 'LOCAL AGENT ONLINE' : 'LOCAL AGENT OFFLINE';
      badge.classList.toggle('supported', localHost && state.localBridgeAvailable);
    }
  }

  function appendHardwareConsole(line) {
    const consoleEl = $('hardwareConsole');
    if (!consoleEl) return;
    const clean = String(line).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, 500);
    if (!clean) return;
    if (consoleEl.querySelector('.console-muted')) consoleEl.textContent = '';
    const row = document.createElement('div');
    row.className = 'console-line';
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const text = document.createElement('span');
    text.textContent = clean;
    row.append(time, text);
    consoleEl.appendChild(row);
    while (consoleEl.children.length > 180) consoleEl.firstElementChild.remove();
    consoleEl.scrollTop = consoleEl.scrollHeight;
    state.serialLineCount++;
    setText('hardwareConsoleCount', `${state.serialLineCount} lines`);
  }

  async function refreshHardwarePorts(force = true) {
    const select = $('hardwarePortSelect');
    const now = Date.now();
    if (!force && now - state.lastPortScanAt < 5000) return;
    state.lastPortScanAt = now;
    if (!localHost) {
      if (select) select.innerHTML = '<option value="">Run the Windows local companion to scan COM ports</option>';
      setText('hardwarePortHelp', 'A hosted Netlify/Vercel page cannot enumerate the PC COM list. Run start_windows.bat and open http://127.0.0.1:8766 on the same PC.');
      setHardwareStatus(serialUnavailableReason(), 'warning');
      setText('hardwareCloudStatus', 'Local desktop companion required');
      setText('hardwareCloudDetail', 'Use the local launcher for USB and Bluetooth Classic SPP.');
      return;
    }
    try {
      const result = await localRequest('/ports');
      state.localBridgeAvailable = true;
      const previous = select?.value || state.serialPortName;
      state.serialPorts = Array.isArray(result.ports) ? result.ports : [];
      const signature = state.serialPorts.map(port => `${port.device}|${port.description || ''}`).join('\n');
      // Do not rebuild the native select while the user is choosing a COM port.
      // The earlier 850 ms refresh loop could repeatedly replace the options and
      // make the dropdown appear empty or impossible to select.
      if (select && signature !== state.portListSignature) {
        state.portListSignature = signature;
        select.replaceChildren();
        if (!state.serialPorts.length) {
          const option = document.createElement('option');
          option.value = '';
          option.textContent = 'No COM ports detected';
          select.appendChild(option);
        } else {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = 'Select a Windows COM port…';
          select.appendChild(placeholder);
          state.serialPorts.forEach(port => {
            const option = document.createElement('option');
            option.value = port.device;
            option.textContent = `${port.device} — ${port.description || 'Serial device'}`;
            select.appendChild(option);
          });
        }
      }
      if (select && previous && state.serialPorts.some(port => port.device === previous)) select.value = previous;
      setText('hardwareCloudStatus', 'Local hardware agent online');
      setText('hardwareCloudDetail', `Scanning Windows COM ports · ${state.serialPorts.length} detected`);
      setText('hardwarePortHelp', state.serialPorts.length
        ? 'Detected directly from Windows. Select the ESP32 USB port or Bluetooth Standard Serial over Bluetooth link COM port.'
        : 'No serial ports detected. Pair ESP32_SOIL_MONITOR in Windows Bluetooth settings and create an Outgoing COM port, or reconnect the USB data cable and check its driver.');
      if (!state.serialConnected) {
        setHardwareStatus(state.serialPorts.length
          ? `${state.serialPorts.length} Windows COM port(s) detected. Select the ESP32 port, then Connect hardware.`
          : 'Local agent is running, but Windows reports no COM ports. Pair Bluetooth SPP or connect the ESP32 by USB, then rescan.', state.serialPorts.length ? '' : 'warning');
      }
    } catch (error) {
      const dependencyMissing = error.status === 503 || /pyserial is unavailable/i.test(error.message);
      state.localBridgeAvailable = dependencyMissing;
      state.portListSignature = null;
      if (select) {
        select.replaceChildren();
        const option = document.createElement('option');
        option.value = '';
        option.textContent = dependencyMissing ? 'Install pySerial to list COM ports' : 'Local hardware agent unavailable';
        select.appendChild(option);
      }
      setText('hardwareCloudStatus', dependencyMissing ? 'Local agent running · pySerial missing' : 'Local hardware agent not running');
      setText('hardwareCloudDetail', dependencyMissing ? 'Close the app and rerun start_windows.bat so the local serial dependency is installed.' : 'Run start_windows.bat from the extracted project folder.');
      setText('hardwarePortHelp', dependencyMissing ? 'The local service is active but pySerial is not available. The COM list cannot be read until the dependency installs.' : 'The serial port list comes from pySerial in the local agent. Start the agent and reload this page.');
      setHardwareStatus(error.message, 'error');
    }
  }

  async function chooseHardwarePort() {
    await refreshHardwarePorts(true);
    $('hardwarePortSelect')?.focus();
    if (state.serialPorts.length) toast('Windows COM ports refreshed. Select your ESP32 port.', 'success');
  }

  async function connectHardware() {
    const selectedPort = $('hardwarePortSelect')?.value || '';
    if (!selectedPort) {
      setHardwareStatus('Select a detected COM port before connecting. If the list is empty, pair the ESP32 and create an Outgoing Bluetooth SPP COM port in Windows.', 'warning');
      toast('No COM port selected. Refresh the list after pairing or plugging in the ESP32.', 'error');
      return;
    }
    const baud = Number($('hardwareBaud')?.value || 115200);
    try {
      setHardwareStatus(`Opening ${selectedPort} at ${baud} baud…`);
      const result = await localRequest('/connect', { method: 'POST', body: { port: selectedPort, baud }, timeout: 8000 });
      state.serialConnected = true;
      state.serialPortName = selectedPort;
      state.serialTelemetry = null;
      state.serialPartial = {};
      state.serialLastPacket = null;
      state.deviceOnline = false;
      setText('hardwarePortMeta', `${selectedPort} · ${result.baud || baud} baud · local Windows serial`);
      setText('hardwareConsoleBaud', `${result.baud || baud} BAUD`);
      setHardwareStatus(result.message || `Connected to ${selectedPort}. Waiting for ESP32 telemetry…`, 'success');
      appendHardwareConsole(`Opened ${selectedPort} at ${baud} baud.`);
      setConnectionState('online', 'LOCAL HARDWARE CONNECTED');
      renderMetrics();
      await pollLocalHardware();
      toast('COM port opened. Waiting for live sensor telemetry.', 'success');
    } catch (error) {
      state.serialConnected = false;
      setHardwareStatus(error.message, 'error');
      toast(`Connection failed: ${error.message}`, 'error');
      renderMetrics();
    }
  }

  async function disconnectHardware() {
    try { await localRequest('/disconnect', { method: 'POST', body: {} }); }
    catch (error) { appendHardwareConsole(`Disconnect note: ${error.message}`); }
    state.serialConnected = false;
    state.serialPort = null;
    state.serialPortName = '';
    state.serialSelectedPort = null;
    state.serialLastPacket = null;
    state.deviceOnline = false;
    state.serialTelemetry = null;
    state.serialPartial = {};
    state.pumpStateKnown = false;
    state.pumpState = null;
    setHardwareStatus('Hardware disconnected. Live readings are no longer current.', 'warning');
    setConnectionState(state.apiOnline ? 'online' : 'idle', state.apiOnline ? 'API CONNECTED' : 'API NOT SET');
    renderMetrics(); renderCharts(); renderHistoryTable();
    toast('Hardware disconnected.', 'success');
  }

  function handleHardwareLine(line, payload = null) {
    const clean = String(line || '').trim();
    if (!clean) return;
    appendHardwareConsole(clean);
    let obj = payload;
    if (!obj && clean.startsWith('{')) {
      try { obj = JSON.parse(clean); } catch (_) { obj = null; }
    }
    if (obj && typeof obj === 'object') {
      if (obj.type === 'event') {
        if (obj.message) appendHardwareConsole(`EVENT: ${obj.message}`);
        return;
      }
      if (obj.type === 'telemetry') {
        const soilValue = Number(obj.soil_moisture ?? obj.soilPercent ?? obj.soil ?? NaN);
        const next = {
          soil_moisture: Number.isFinite(soilValue) && soilValue >= 0 && soilValue <= 100 ? soilValue : null,
          soil_ok: obj.soil_ok === true || obj.soilOK === true,
          soil_calibrated: obj.soil_calibrated === true || obj.calibrated === true,
          temperature: Number(obj.temperature ?? obj.temperatureC ?? NaN),
          humidity: Number(obj.humidity ?? obj.humidityPct ?? NaN),
          dht_ok: obj.dht_ok === true || obj.dhtOK === true,
          pump_state: typeof obj.pump_state === 'boolean' ? obj.pump_state : (typeof obj.pumpOn === 'boolean' ? obj.pumpOn : null),
          auto_mode: obj.auto_mode === true || obj.autoMode === true,
          auto_enabled: typeof obj.auto_enabled === 'boolean' ? obj.auto_enabled : undefined,
          threshold: Number(obj.start_threshold ?? obj.threshold ?? 30),
          stop_threshold: Number(obj.stop_threshold ?? 80),
          pump_is_automatic: obj.pump_is_automatic === true,
          user_calibrated: obj.user_calibrated === true,
          control_mode: String(obj.control_mode || 'UNKNOWN'),
          manual_override_active: obj.manual_override_active === true,
          manual_override_remaining_ms: Number(obj.manual_override_remaining_ms) || 0,
          auto_block_reason: String(obj.auto_block_reason || ''),
          total_pump_seconds: Number(obj.total_pump_seconds) || 0,
          auto_runs: Number(obj.auto_runs) || 0,
          soil_errors: Number(obj.soil_errors) || 0,
          dht_errors: Number(obj.dht_errors) || 0,
          bt_connected: obj.bt_connected === true,
          usb_active: obj.usb_active === true
        };
        if (!Number.isFinite(next.temperature)) next.temperature = null;
        if (!Number.isFinite(next.humidity)) next.humidity = null;
        state.serialTelemetry = next;
        state.telemetry = next;
        state.telemetryTime = new Date();
        captureIrrigationTelemetry(next, state.telemetryTime);
        state.serialLastPacket = Date.now();
        state.deviceOnline = true;
        if (typeof next.pump_state === 'boolean') {
          state.pumpState = next.pump_state;
          state.pumpStateKnown = true;
        }
        state.settings = {
          auto_enabled: typeof next.auto_enabled === 'boolean' ? next.auto_enabled : next.auto_mode,
          threshold: next.threshold,
          stop_threshold: next.stop_threshold
        };
        const autoSwitch = $('autoMode');
        if (autoSwitch && document.activeElement !== autoSwitch) autoSwitch.checked = state.settings.auto_enabled;
        const startSlider = $('threshold');
        if (startSlider && document.activeElement !== startSlider) startSlider.value = String(next.threshold);
        const stopSlider = $('stopThreshold');
        if (stopSlider && document.activeElement !== stopSlider) stopSlider.value = String(next.stop_threshold);
        setText('thresholdValue', `${next.threshold}%`);
        setText('stopThresholdValue', `${next.stop_threshold}%`);
        setText('overviewAutoLabel', state.settings.auto_enabled ? 'AUTOMATION ENABLED' : 'AUTOMATION OFF');
        if (state.telemetryTime.getTime() - state.serialLastHistoryAt >= 2000) {
          state.serialHistory.unshift({
            created_at: state.telemetryTime.toISOString(),
            soil_moisture: next.soil_moisture, temperature: next.temperature,
            humidity: next.humidity, soil_ok: next.soil_ok, dht_ok: next.dht_ok,
            pump_state: next.pump_state
          });
          state.serialHistory = state.serialHistory.slice(0, 250);
          state.serialLastHistoryAt = state.telemetryTime.getTime();
          renderHistoryTable(); renderCharts();
        }
        renderMetrics();
        setHardwareStatus('Connected · live ESP32 telemetry is arriving.', 'success');
        setConnectionState('online', 'LOCAL HARDWARE CONNECTED');
        return;
      }
    }

    // Text parser remains compatible with the user's earlier human-readable sketch.
    const partial = state.serialPartial;
    let match;
    if ((match = clean.match(/soil\s+moisture\s*:\s*(-?\d+(?:\.\d+)?)\s*%/i))) {
      partial.soil_moisture = Number(match[1]);
      partial.soil_ok = partial.soil_moisture >= 0 && partial.soil_moisture <= 100;
      partial.soil_calibrated = partial.soil_ok;
    }
    if ((match = clean.match(/temperature\s*:\s*(-?\d+(?:\.\d+)?)/i))) { partial.temperature = Number(match[1]); partial.temperatureAt = Date.now(); }
    if ((match = clean.match(/humidity\s*:\s*(-?\d+(?:\.\d+)?)/i))) { partial.humidity = Number(match[1]); partial.humidityAt = Date.now(); }
    if (/soil\s*:\s*sensor\s*\/\s*adc\s*error|soil\s*:\s*(?:error|invalid)|soil\s+(?:sensor|adc)\s+(?:error|invalid)/i.test(clean)) partial.soil_ok = false;
    if (/soil\s+status\s*:\s*(?:ok|connected|valid)/i.test(clean)) partial.soil_ok = true;
    if (/not calibrated|calibration required/i.test(clean)) partial.soil_calibrated = false;
    if (/dht22.*(?:error|fail)|dht\s+sensor\s+(?:error|fail)/i.test(clean)) { partial.dht_ok = false; partial.dhtErrorAt = Date.now(); }
    if (/dht22\s+status\s*:\s*(?:ok|connected|valid)/i.test(clean)) partial.dht_ok = true;
    if ((match = clean.match(/(?:pump(?:\s+state)?|pump_state|pump)\s*:\s*(on|off|1|0)/i))) {
      state.pumpState = /^(on|1)$/i.test(match[1]); state.pumpStateKnown = true;
    }
    if ((match = clean.match(/control\s+mode\s*:\s*(AUTO|MANUAL(?:\s+OVERRIDE)?)/i))) partial.control_mode = match[1].toUpperCase();
    if ((match = clean.match(/auto\s+(?:enabled|mode)\s*:\s*(on|off|enabled|disabled|1|0)/i))) partial.auto_enabled = /^(on|enabled|1)$/i.test(match[1]);
    if ((match = clean.match(/pump\s+automatic\s*:\s*(true|false|1|0)/i))) partial.pump_is_automatic = /^(true|1)$/i.test(match[1]);
    const dhtPairFresh = partial.temperatureAt && partial.humidityAt && Math.abs(partial.temperatureAt - partial.humidityAt) < 4000;
    if (dhtPairFresh) partial.dht_ok = true;
    const hasValue = partial.soil_moisture != null || partial.temperature != null || partial.humidity != null;
    if (!hasValue) return;
    const now = new Date();
    state.serialTelemetry = {
      soil_moisture: partial.soil_moisture ?? null,
      soil_ok: partial.soil_ok === true, soil_calibrated: partial.soil_calibrated === true,
      temperature: partial.temperature ?? null, humidity: partial.humidity ?? null,
      dht_ok: partial.dht_ok === true, pump_state: state.pumpStateKnown ? state.pumpState : null,
      control_mode: partial.control_mode || '', auto_enabled: partial.auto_enabled,
      auto_mode: partial.auto_mode, pump_is_automatic: partial.pump_is_automatic
    };
    state.telemetry = state.serialTelemetry;
    state.telemetryTime = now;
    captureIrrigationTelemetry(state.serialTelemetry, now);
    state.serialLastPacket = Date.now();
    state.deviceOnline = true;
    if (now.getTime() - state.serialLastHistoryAt >= 2000) {
      state.serialHistory.unshift({ created_at: now.toISOString(), ...state.serialTelemetry });
      state.serialHistory = state.serialHistory.slice(0, 250);
      state.serialLastHistoryAt = now.getTime();
      renderHistoryTable(); renderCharts();
    }
    renderMetrics();
  }

  async function pollLocalHardware() {
    if (!localHost || state.localPollBusy) return;
    state.localPollBusy = true;
    let statusModeOverride = null;
    try {
      const result = await localRequest(`/state?after=${state.localSeq}`, { timeout: 1800 });
      state.localBridgeAvailable = true;
      if (result.pyserial_available === false) {
        setText('hardwareCloudStatus', 'Local agent running · pySerial missing');
        setText('hardwareCloudDetail', 'Rerun start_windows.bat to install pySerial before scanning COM ports.');
        statusModeOverride = 'error';
        setHardwareStatus(`Local agent is running, but pySerial could not load: ${result.pyserial_error || 'dependency unavailable'}`, 'error');
        return;
      }
      const wasConnected = state.serialConnected;
      state.serialConnected = Boolean(result.connected);
      state.serialPortName = result.port || '';
      if (Array.isArray(result.events)) {
        result.events.forEach(event => {
          state.localSeq = Math.max(state.localSeq, Number(event.seq) || 0);
          handleHardwareLine(event.line || '', event.payload || null);
        });
      }
      if (Number.isFinite(Number(result.cursor))) state.localSeq = Math.max(state.localSeq, Number(result.cursor));
      if (state.serialConnected) {
        setText('hardwarePortMeta', `${result.port} · ${result.baud} baud · local Windows serial`);
        setText('hardwareConsoleBaud', `${result.baud} BAUD`);
        statusModeOverride = state.serialLastPacket ? 'success' : 'warning';
        setHardwareStatus(state.serialLastPacket ? 'COM port open · telemetry is being monitored.' : 'COM port open · waiting for ESP32 sensor packets…', statusModeOverride);
        if (!wasConnected) { setConnectionState('online', 'LOCAL HARDWARE CONNECTED'); renderMetrics(); }
      } else if (wasConnected) {
        state.serialLastPacket = null;
        state.deviceOnline = false;
        state.serialTelemetry = null;
        state.pumpStateKnown = false;
        state.pumpState = null;
        statusModeOverride = 'warning';
        setHardwareStatus('Serial connection closed. Check the cable/Bluetooth COM port and reconnect.', 'warning');
        setConnectionState(state.apiOnline ? 'online' : 'idle', state.apiOnline ? 'API CONNECTED' : 'API NOT SET');
        renderMetrics(); renderCharts();
      }
      if (result.last_error) { statusModeOverride = 'error'; setHardwareStatus(result.last_error, 'error'); }
    } catch (error) {
      if (state.localBridgeAvailable) setHardwareStatus(error.message, 'error');
      state.localBridgeAvailable = false;
      statusModeOverride = 'error';
    } finally {
      state.localPollBusy = false;
      const visibleMessage = $('hardwareConnectStatus')?.querySelector('span')?.textContent || (state.localBridgeAvailable ? 'Local hardware agent online.' : 'Local hardware agent offline.');
      const defaultMode = state.serialConnected ? (state.serialLastPacket ? 'success' : 'warning') : (state.localBridgeAvailable ? '' : 'warning');
      setHardwareStatus(visibleMessage, statusModeOverride || defaultMode);
    }
  }

  async function sendHardwareCommand(command) {
    const cmd = String(command || '').trim();
    if (!cmd) return;
    if (!state.serialConnected) {
      toast('Connect the ESP32 COM port before sending a command.', 'error');
      return false;
    }
    // Website commands are simple mode/pump instructions. The ESP32 owns the
    // control loop; it continues running when the browser or local bridge closes.
    try {
      const result = await localRequest('/command', { method: 'POST', body: { command: cmd } });
      appendHardwareConsole(`> ${cmd}`);
      setHardwareStatus(result.message || `Command sent: ${cmd}`, 'success');
      if (cmd === 'PUMP OFF' || cmd === 'PUMP ON' || cmd === 'AUTO OFF' || cmd === 'AUTO ON') await pollLocalHardware();
      return true;
    } catch (error) {
      setHardwareStatus(error.message, 'error');
      toast(`Command failed: ${error.message}`, 'error');
      return false;
    }
  }

  // Hardware connection controls — explicit bindings are required for the
  // COM-port scanner, connect/disconnect actions and firmware command shortcuts.
  $('connectHardwareTopbar')?.addEventListener('click', () => setPage('hardware'));
  $('chooseHardwarePort')?.addEventListener('click', chooseHardwarePort);
  $('refreshHardwarePorts')?.addEventListener('click', chooseHardwarePort);
  $('connectHardware')?.addEventListener('click', connectHardware);
  $('disconnectHardware')?.addEventListener('click', disconnectHardware);
  $('hardwarePortSelect')?.addEventListener('change', event => {
    state.serialSelectedPort = event.target.value || null;
    const selected = state.serialPorts.find(port => port.device === event.target.value);
    setText('hardwarePortMeta', selected ? `${selected.device} · ${selected.description || 'Serial device'} · ready to connect` : 'No COM port selected.');
    setHardwareStatus(selected ? `${selected.device} selected. Choose the matching ESP32 COM port and connect.` : 'Select the ESP32 COM port to enable Connect hardware.', selected ? '' : 'warning');
  });
  document.querySelectorAll('[data-serial-command]').forEach(button => {
    button.addEventListener('click', () => sendHardwareCommand(button.dataset.serialCommand));
  });
  $('sendHardwareCommand')?.addEventListener('click', () => {
    const input = $('hardwareCommandInput');
    if (!input) return;
    const value = input.value.trim();
    if (!value) return;
    sendHardwareCommand(value).then(sent => { if (sent) input.value = ''; });
  });
  $('hardwareCommandInput')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); $('sendHardwareCommand')?.click(); }
  });
  $('clearHardwareConsole')?.addEventListener('click', () => {
    const consoleEl = $('hardwareConsole');
    if (consoleEl) consoleEl.innerHTML = '<span class="console-muted">Console cleared. Incoming device messages will appear here.</span>';
    state.serialLineCount = 0;
    setText('hardwareConsoleCount', '0 lines');
  });

  // Irrigation settings and manual control
  $('pumpOn').addEventListener('click', () => sendPumpCommand(true));
  $('pumpOff').addEventListener('click', () => sendPumpCommand(false));
  $('threshold').addEventListener('input', event => setText('thresholdValue', `${event.target.value}%`));
  $('stopThreshold').addEventListener('input', event => setText('stopThresholdValue', `${event.target.value}%`));
  $('autoMode').addEventListener('change', async event => {
    const requested = Boolean(event.target.checked);
    const previous = state.serialTelemetry?.auto_enabled ?? state.settings.auto_enabled;
    if (!state.serialConnected) {
      event.target.checked = Boolean(previous);
      toast('Connect the ESP32 on the Hardware page before changing AUTO mode. The controller continues its local mode while disconnected.', 'error');
      return;
    }
    const sent = await sendHardwareCommand(requested ? 'AUTO ON' : 'AUTO OFF');
    if (!sent) {
      event.target.checked = Boolean(previous);
      return;
    }
    state.settings.auto_enabled = requested;
    setText('overviewAutoLabel', requested ? 'AUTOMATION ENABLED' : 'AUTOMATION OFF');
    setText('settingsFeedback', requested
      ? 'AUTO ON sent. The ESP32 starts locally at/below the START percentage and does not need the website to remain connected.'
      : 'AUTO OFF sent. The ESP32 is now in MANUAL mode; use Manual ON/OFF or the BOOT button.');
    toast(requested ? 'Automatic irrigation enabled on ESP32.' : 'Automatic irrigation disabled.', 'success');
  });
  $('saveIrrigation').addEventListener('click', saveIrrigationSettings);

  // Farm records: crop entries are user-entered; pump events/cycles are built from telemetry.
  document.querySelectorAll('[data-record-tab]').forEach(button => button.addEventListener('click', () => setRecordTab(button.dataset.recordTab)));
  $('cropPlantingDate').value = localDateInputValue();
  $('cropRecordForm').addEventListener('submit', createCropRecord);
  $('cropHistoryTable').addEventListener('click', event => {
    const button = event.target.closest('[data-delete-crop]');
    if (!button) return;
    const id = button.dataset.deleteCrop;
    const record = state.cropRecords.find(item => item.id === id);
    if (!record || !window.confirm(`Remove the ${record.crop} record for ${record.field}?`)) return;
    state.cropRecords = state.cropRecords.filter(item => item.id !== id);
    saveLocalRecords(); renderCropHistory(); toast('Crop record removed.');
  });
  $('clearIrrigationHistory').addEventListener('click', () => {
    if (!state.irrigationEvents.length) { toast('There are no irrigation events to clear.'); return; }
    if (!window.confirm('Clear all locally saved irrigation events? Completed watering cycles will be kept.')) return;
    state.irrigationEvents = []; saveLocalRecords(); renderIrrigationHistory(); toast('Local irrigation event history cleared.');
  });
  $('exportRecords').addEventListener('click', exportFarmRecords);

  // Crop Doctor capture, upload and report interactions are owned by crop-doctor.js.
  window.addEventListener('farmvoice:authenticated', () => {
    state.cropRecords = readLocalRecord(CROP_RECORDS_KEY, []);
    state.irrigationEvents = readLocalRecord(IRRIGATION_EVENTS_KEY, []);
    state.wateringCycles = readLocalRecord(WATERING_CYCLES_KEY, []);
    state.pumpTracker = readLocalRecord(PUMP_TRACKER_KEY, { lastPumpState: null, lastMode: '', lastAutoEnabled: null, activeCycle: null });
    state.activeWateringCycle = state.pumpTracker?.activeCycle || null;
    loadAccountDataFromServer();
  });

  // Assistant
  $('chatForm').addEventListener('submit', event => {
    event.preventDefault(); const input = $('chatInput'); const value = input.value.trim();
    if (!value) return; input.value = ''; sendChat(value);
  });
  document.querySelectorAll('[data-prompt]').forEach(button => button.addEventListener('click', () => sendChat(button.dataset.prompt)));
  // Farm records export is bound above; the legacy sensor-only exporter remains available for API consumers.

  // Initial UI state — no fabricated sensor values or inferred trend.
  $('todayDate').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
  renderRecordsWorkspace();
  window.FarmVoiceWeather?.init();
  window.FarmVoiceWeather?.setFarmContext({ cropRecords: state.cropRecords, sensorRows: chartRows() });
  window.FarmVoiceApp = {
    syncAccountData: scheduleAccountDataSync,
    syncAccountDataNow,
    reloadAccountData: loadAccountDataFromServer
  };
  if (window.FarmVoiceAuth?.getSession()) await loadAccountDataFromServer();
  const initialPage = location.hash.replace('#', '');
  setPage(PAGE_NAMES[initialPage] ? initialPage : 'overview', false);
  refreshHardwarePorts();
  setHardwareStatus(localHost ? 'Checking the local Windows hardware agent…' : serialUnavailableReason(), localHost ? '' : 'warning');
  pollLocalHardware();
  window.setInterval(() => { pollLocalHardware(); if (state.page === 'hardware' && !state.serialConnected) refreshHardwarePorts(false); }, 850);
  window.setInterval(() => { if (state.activeWateringCycle) renderWateringCycles(); }, 1000);
  setText('hardwareCloudStatus', apiBase() ? 'API URL configured' : 'API not configured');
  setText('hardwareCloudDetail', apiBase() ? apiBase() : 'Configure the deployed Flask API for mobile and remote monitoring.');
  pollAPI({ quiet: true });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  window.addEventListener('resize', () => { renderCharts(); });
})();
