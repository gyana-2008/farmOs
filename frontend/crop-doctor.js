/* Farm Voice Crop Doctor — local, account-scoped visual-reference comparison. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const API = '/local-api';
  const DIAGNOSES_KEY = 'farmvoice_crop_diagnoses_v1';
  const state = {
    file: null, objectUrl: null, stream: null, facingMode: 'environment',
    referencesReady: false, modelReady: false, modelState: 'checking', referencePoll: null, diagnoses: [], currentReport: null,
    busy: false, accountId: null
  };

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const safeText = (id, value) => { const node = $(id); if (node) node.textContent = value; };
  const scopedKey = () => window.FarmVoiceAuth?.storageKey(DIAGNOSES_KEY) || `farmvoice:account:unassigned:${DIAGNOSES_KEY}`;

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(`${API}${path}`, {
        method: options.method || 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: options.body ? { 'Content-Type': 'application/json' } : {},
        body: options.body ? JSON.stringify(options.body) : undefined
      });
    } catch (_) {
      throw new Error('The local Farm Voice service could not be reached. Start the application with start_windows.bat and retry.');
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || payload.message || `Request failed (${response.status}).`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  function setCameraState(active, label) {
    const node = $('cameraState');
    if (!node) return;
    node.classList.toggle('active', active);
    node.textContent = label;
  }

  function stopCamera({ keepPhoto = true } = {}) {
    if (state.stream) {
      state.stream.getTracks().forEach(track => track.stop());
      state.stream = null;
    }
    const video = $('cameraVideo');
    if (video) { video.pause(); video.srcObject = null; video.hidden = true; }
    if ($('startCamera')) $('startCamera').disabled = false;
    if ($('switchCamera')) $('switchCamera').disabled = true;
    if ($('capturePhoto')) $('capturePhoto').disabled = true;
    if ($('stopCamera')) $('stopCamera').disabled = true;
    if (keepPhoto && state.file && state.objectUrl) {
      $('photoPreview').src = state.objectUrl;
      $('photoPreview').hidden = false;
      $('cameraEmpty').hidden = true;
    } else if ($('cameraEmpty')) {
      $('photoPreview').hidden = true;
      $('cameraEmpty').hidden = false;
    }
    setCameraState(false, state.file && keepPhoto ? 'PHOTO READY' : 'CAMERA OFF');
  }

  function secureCameraContext() {
    return window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  }

  async function startCamera() {
    if (!secureCameraContext() || !navigator.mediaDevices?.getUserMedia) {
      updatePhotoStatus('Camera access requires HTTPS or localhost. You can still upload a photograph.');
      return;
    }
    stopCamera({ keepPhoto: true });
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: state.facingMode }, width: { ideal: 1280 }, height: { ideal: 960 } }
      });
      const video = $('cameraVideo');
      video.srcObject = state.stream;
      video.hidden = false;
      $('photoPreview').hidden = true;
      $('cameraEmpty').hidden = true;
      await video.play();
      $('startCamera').disabled = true;
      $('switchCamera').disabled = false;
      $('capturePhoto').disabled = false;
      $('stopCamera').disabled = false;
      const settings = state.stream.getVideoTracks()[0]?.getSettings?.() || {};
      safeText('cameraResolution', settings.width && settings.height ? `${settings.width} × ${settings.height}` : 'LIVE CAMERA PREVIEW');
      setCameraState(true, 'CAMERA ACTIVE');
      updatePhotoStatus('Camera is active. Frame one affected leaf and capture when ready.');
    } catch (error) {
      const message = error.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access in your browser settings.'
        : error.name === 'NotFoundError' ? 'No camera was found. Choose a saved photograph instead.'
          : error.name === 'NotReadableError' ? 'The camera is being used by another app. Close it and retry.'
            : 'The camera could not start. Upload a saved photograph instead.';
      stopCamera({ keepPhoto: true });
      updatePhotoStatus(message);
    }
  }

  async function capturePhoto() {
    const video = $('cameraVideo');
    if (!state.stream || !video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
    if (!blob) { updatePhotoStatus('The camera frame could not be captured. Please try again.'); return; }
    setPhoto(new File([blob], `farmvoice-leaf-${Date.now()}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
    stopCamera({ keepPhoto: true });
  }

  function updatePhotoStatus(message) { safeText('photoStatus', message); }
  function getSelectedCrop() {
    const selected = $('cropType')?.value || 'Tomato';
    if (selected === 'Other') return ($('cropTypeCustom')?.value || '').trim() || 'Other';
    return selected;
  }

  function updateSubmitAvailability() {
    const button = $('submitCrop');
    if (!button) return;
    const crop = getSelectedCrop();
    const tomatoFallback = crop.toLowerCase() === 'tomato' && state.referencesReady;
    const canRun = state.modelReady || tomatoFallback;
    button.disabled = !state.file || state.busy || !canRun;
    const hint = $('cropSubmitHint');
    if (hint) {
      hint.textContent = !state.file ? 'Select a clear leaf photograph to begin.'
        : state.modelReady ? 'Local MobileNetV2 is available. Choose the crop or use Auto-detect.'
          : tomatoFallback ? 'MobileNetV2 is not installed. The limited synthetic tomato-reference fallback is available.'
            : 'Run Install_Crop_AI_Model.bat once to enable multi-crop screening and automatic crop identification.';
    }
    if ($('cropTypeCustom')) $('cropTypeCustom').hidden = $('cropType')?.value !== 'Other';
  }

  function revokePhoto() {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }

  function setPhoto(file) {
    if (!(file instanceof File) || !/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      updatePhotoStatus('Choose a JPG, PNG or WEBP photograph.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      updatePhotoStatus('This image is larger than 10 MB. Choose a smaller photograph.');
      return;
    }
    stopCamera({ keepPhoto: false });
    revokePhoto();
    state.file = file;
    state.objectUrl = URL.createObjectURL(file);
    const image = $('photoPreview');
    image.src = state.objectUrl;
    image.hidden = false;
    $('cameraVideo').hidden = true;
    $('cameraEmpty').hidden = true;
    $('downloadPhoto').disabled = false;
    $('clearPhoto').disabled = false;
    updatePhotoStatus(`${file.name || 'Captured leaf'} · ${(file.size / 1024).toFixed(0)} KB`);
    safeText('cameraResolution', 'IMAGE SELECTED · READY');
    setCameraState(false, 'PHOTO READY');
    updateSubmitAvailability();
    resetResult();
  }

  function clearPhoto() {
    stopCamera({ keepPhoto: false });
    revokePhoto();
    state.file = null;
    $('cropFile').value = '';
    $('photoPreview').removeAttribute('src');
    $('photoPreview').hidden = true;
    $('cameraEmpty').hidden = false;
    $('downloadPhoto').disabled = true;
    $('clearPhoto').disabled = true;
    updatePhotoStatus('No photograph selected');
    safeText('cameraResolution', 'PHOTO WORKSPACE · 4:3');
    setCameraState(false, 'CAMERA OFF');
    updateSubmitAvailability();
    resetResult();
  }

  function setProgress(active, states = {}) {
    const card = $('cropAnalysisProgress');
    if (card) card.hidden = !active;
    const messages = {
      photo: 'Checking that the photograph opens correctly, has enough detail and is not too dark.',
      context: 'Synchronising this signed-in farm account and checking which weather, soil and irrigation records are actually available.',
      model: 'Running the installed MobileNetV2 v1.1 locally on this PC. If it is not installed, the tomato-only synthetic reference fallback is used.',
      report: 'Combining the image-screening output with your selected symptoms and available farm context, then preparing the report.'
    };
    const activeStep = Object.entries(states).find(([, value]) => value === 'Active');
    const live = $('cropProcessLive');
    if (live) live.textContent = !active ? '' : (activeStep ? messages[activeStep[0]] : 'Local screening is complete. Review the result and its limitations below.');
    document.querySelectorAll('#cropProgressSteps [data-step]').forEach(node => {
      const value = states[node.dataset.step] || 'Waiting';
      node.dataset.state = value.toLowerCase();
      const label = node.querySelector('b');
      if (label) label.textContent = value;
    });
  }

  function resetResult() {
    const root = $('cropResult');
    if (!root) return;
    root.innerHTML = `<div class="result-symbol"><svg class="icon"><use href="#i-scan"/></svg></div><div><span class="section-eyebrow">PLANT HEALTH SCREENING</span><h3>No assessment yet</h3><p>Capture or upload one clear leaf photograph, identify the crop if you know it, and add any visible symptoms. Available farm weather, soil and irrigation records are reviewed separately.</p></div><span class="result-state">READY</span>`;
  }

  function makeList(items) {
    const list = document.createElement('ul');
    list.className = 'cd-result-list';
    (items || []).forEach(item => {
      const li = document.createElement('li');
      li.textContent = item;
      list.appendChild(li);
    });
    return list;
  }

  function appendHeading(parent, text) {
    const node = document.createElement('div');
    node.className = 'cd-result-subhead';
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function speakSummary(report) {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return;
    const text = [
      report.title,
      report.assessment_detail,
      report.primary_condition?.cause,
      report.primary_condition?.urgency
    ].filter(Boolean).join('. ');
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 1100));
    utterance.lang = 'en-IN';
    utterance.rate = 0.94;
    window.speechSynthesis.speak(utterance);
  }

  function renderDiagnosis(report) {
    state.currentReport = report;
    const root = $('cropResult');
    root.replaceChildren();
    const isModel = report.model_backend === 'mobilenetv2';
    const hero = document.createElement('div'); hero.className = 'result-symbol'; hero.innerHTML = '<svg class="icon"><use href="#i-scan"/></svg>';
    const lead = document.createElement('div');
    const eyebrow = document.createElement('span'); eyebrow.className = 'section-eyebrow'; eyebrow.textContent = `PLANT HEALTH SCREENING · ${String(report.crop_type || 'PLANT').toUpperCase()}`;
    const title = document.createElement('h3'); title.textContent = report.title || 'Leaf assessment completed';
    const detail = document.createElement('p'); detail.textContent = report.assessment_detail || 'Review the screening result and supporting field context.';
    const voiceButton = document.createElement('button'); voiceButton.type = 'button'; voiceButton.className = 'text-button cd-read-summary'; voiceButton.textContent = '▶ Read short summary';
    voiceButton.disabled = !('speechSynthesis' in window);
    voiceButton.addEventListener('click', () => speakSummary(report));
    lead.append(eyebrow, title, detail, voiceButton);
    const stateTag = document.createElement('span'); stateTag.className = 'result-state';
    stateTag.textContent = /uncertain|disagree|outside|weak|several/i.test(report.assessment || '') ? 'REVIEW NEEDED' : 'REPORT SAVED';
    root.append(hero, lead, stateTag);

    const layout = document.createElement('div'); layout.className = 'cd-diagnosis-layout';
    const main = document.createElement('div'); main.className = 'cd-diagnosis-primary';
    const top = document.createElement('div'); top.className = 'cd-diagnosis-top';
    const preview = document.createElement('img'); preview.className = 'cd-diagnosis-photo'; preview.alt = 'Leaf image submitted for local plant-health screening';
    preview.src = report.image_preview_data || '';
    const copy = document.createElement('div');
    const match = report.matches?.[0] || {};
    const label = document.createElement('span'); label.className = 'section-eyebrow';
    label.textContent = report.assessment === 'Model uncertain' ? 'LOW-SUPPORT MODEL CANDIDATE' : (match.kind || report.primary_condition?.kind || 'SCREENING RESULT');
    const name = document.createElement('h4'); name.textContent = match.name || report.primary_condition?.name || 'No clear match';
    const desc = document.createElement('p'); desc.textContent = report.primary_condition?.pattern || 'No distinctive disease pattern was established from this image.';
    const score = document.createElement('span'); score.className = 'cd-match-index';
    if (isModel) score.textContent = `MobileNetV2 model score · ${Number(match.model_score || report.model_score || 0).toFixed(1)} / 100 · not field accuracy`;
    else score.textContent = `Relative visual similarity · ${Number(match.similarity_index || 0).toFixed(1)} / 100`;
    copy.append(label, name, desc, score);
    top.append(preview, copy); main.appendChild(top);

    appendHeading(main, report.assessment === 'Model uncertain' ? 'Leading candidate · not a diagnosis' : 'What this condition can mean');
    const cause = document.createElement('p'); cause.className = 'cd-result-text'; cause.textContent = report.primary_condition?.cause || 'No cause information is available for this pattern.'; main.appendChild(cause);
    appendHeading(main, isModel ? 'Top model classes' : 'Closest synthetic reference matches');
    const matchList = document.createElement('div'); matchList.className = 'cd-match-list';
    (report.matches || []).forEach(item => {
      const row = document.createElement('div'); row.className = 'cd-match-row';
      const left = document.createElement('div');
      const b = document.createElement('b'); b.textContent = item.name;
      const small = document.createElement('small'); small.textContent = item.kind || (isModel ? 'Model class' : 'Reference condition');
      const track = document.createElement('div'); track.className = 'cd-match-track';
      const fill = document.createElement('i');
      const valueNumber = isModel ? Number(item.model_score) : Number(item.similarity_index);
      fill.style.width = `${Math.max(0, Math.min(100, Number.isFinite(valueNumber) ? valueNumber : 0))}%`; track.appendChild(fill);
      left.append(b, small, track);
      const value = document.createElement('span'); value.className = 'cd-match-score'; value.textContent = `${(Number.isFinite(valueNumber) ? valueNumber : 0).toFixed(1)}`;
      row.append(left, value); matchList.appendChild(row);
    });
    main.appendChild(matchList);
    appendHeading(main, 'Practical precautions'); main.appendChild(makeList(report.primary_condition?.precautions));
    appendHeading(main, 'Prevention steps'); main.appendChild(makeList(report.primary_condition?.prevention));
    const action = document.createElement('div'); action.className = 'cd-next-step';
    const actionTitle = document.createElement('strong'); actionTitle.textContent = 'Priority to consider';
    const actionText = document.createElement('p'); actionText.textContent = report.primary_condition?.urgency || 'Monitor the plant and compare fresh photographs over time.';
    action.append(actionTitle, actionText); main.appendChild(action);

    const side = document.createElement('div'); side.className = 'cd-diagnosis-side';
    appendHeading(side, 'What your field records show');
    const notes = document.createElement('div'); notes.className = 'cd-context-note-list';
    (report.context_notes || []).forEach(item => { const line = document.createElement('div'); line.className = 'cd-context-note'; line.textContent = item; notes.appendChild(line); });
    side.appendChild(notes);
    appendHeading(side, 'Your observations');
    const selected = document.createElement('p'); selected.className = 'cd-result-text';
    const symptomSupport = report.symptom_support || {};
    const symptomText = (report.symptoms_selected || []).length ? report.symptoms_selected.join(' · ') : 'No symptom checklist items selected.';
    const supportText = symptomSupport.note ? `\n\n${symptomSupport.note}` : '';
    selected.textContent = symptomText + supportText;
    side.appendChild(selected);
    if (report.field_notes) {
      appendHeading(side, 'Field notes');
      const notesP = document.createElement('p'); notesP.className = 'cd-result-text'; notesP.textContent = report.field_notes; side.appendChild(notesP);
    }
    appendHeading(side, 'Photo quality check');
    const quality = report.photo_quality || {};
    const qualityBox = document.createElement('div');
    qualityBox.className = 'cd-quality-note';
    const qualityTitle = document.createElement('b');
    qualityTitle.textContent = quality.status || 'Not measured';
    const qualityText = document.createElement('p');
    const qualityWarnings = Array.isArray(quality.warnings) ? quality.warnings : [];
    qualityText.textContent = qualityWarnings.length ? qualityWarnings.join(' ') : 'Basic brightness, contrast and edge-detail checks did not flag an obvious capture problem. Keep one leaf centred and inspect the underside too.';
    qualityBox.append(qualityTitle, qualityText);
    if (quality.note) { const note = document.createElement('small'); note.textContent = quality.note; qualityBox.appendChild(note); }
    side.appendChild(qualityBox);
    appendHeading(side, 'Assessment method');
    const method = document.createElement('p'); method.className = 'cd-result-text'; method.textContent = report.method || 'Local image screening and separately supplied field context.'; side.appendChild(method);
    if (report.model_warning) {
      const warning = document.createElement('p'); warning.className = 'cd-model-warning'; warning.textContent = report.model_warning; side.appendChild(warning);
    }
    if (Array.isArray(report.sources) && report.sources.length) {
      appendHeading(side, 'Extension guidance');
      const sourceList = document.createElement('div'); sourceList.className = 'cd-source-list';
      report.sources.forEach(item => {
        if (!item || !/^https:\/\//i.test(String(item.url || ''))) return;
        const link = document.createElement('a'); link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = item.label || 'Read extension guidance';
        sourceList.appendChild(link);
      });
      side.appendChild(sourceList);
    }
    if (!isModel && report.reference_attribution) {
      const attribution = document.createElement('p'); attribution.className = 'cd-attribution'; attribution.textContent = 'The bundled tomato comparison examples are synthetic illustrations, not verified field photographs. Mirrored views are not additional independent samples.';
      side.appendChild(attribution);
    }
    appendHeading(side, 'Optional external cross-check');
    const lensText = document.createElement('p'); lensText.className = 'cd-result-text'; lensText.textContent = 'Google Lens can be opened for a separate manual check. You must upload the same photograph there yourself; Farm Voice does not send images to Google or import Lens results.';
    const lens = document.createElement('a'); lens.className = 'cd-external-check'; lens.href = 'https://lens.google.com/'; lens.target = '_blank'; lens.rel = 'noopener noreferrer'; lens.textContent = 'Open Google Lens manually ↗';
    side.append(lensText, lens);

    layout.append(main, side);
    root.appendChild(layout);
  }

  async function loadReferenceStatus() {
    if (state.referencePoll) clearTimeout(state.referencePoll);
    try {
      const result = await api('/crop/references');
      const model = result.model || {};
      state.modelReady = !!model.ready;
      state.modelState = model.state || 'unknown';
      safeText('cropRefCount', `${Number(result.completed || 0)} / 20`);
      const progress = $('cropRefProgress');
      if (progress) progress.style.width = `${Math.max(0, Math.min(100, Number(result.completed || 0) / 20 * 100))}%`;
      const modelMessage = state.modelReady
        ? 'MobileNetV2 v1.1 is available locally · PlantDoc fine-tuned · 38 classes · 14 crop types.'
        : `${model.message || 'MobileNetV2 is not installed.'} Tomato-only synthetic fallback is available when its 20 views are ready.`;
      safeText('cropModelStatus', modelMessage);
      if (result.ready && Array.isArray(result.references) && result.references.length === 20) {
        if ($('retryCropLibrary')) $('retryCropLibrary').hidden = true;
        state.referencesReady = true;
        updateSubmitAvailability();
        return;
      }
      state.referencesReady = false;
      if (result.state === 'error') {
        if ($('retryCropLibrary')) $('retryCropLibrary').hidden = false;
        safeText('cropModelStatus', `${modelMessage} Tomato fallback: ${result.message || 'reference library could not be prepared.'}`);
        updateSubmitAvailability();
        return;
      }
      if ($('retryCropLibrary')) $('retryCropLibrary').hidden = true;
      updateSubmitAvailability();
      state.referencePoll = setTimeout(loadReferenceStatus, 2500);
    } catch (error) {
      state.referencesReady = false;
      if ($('retryCropLibrary')) $('retryCropLibrary').hidden = false;
      safeText('cropModelStatus', error.message);
      updateSubmitAvailability();
      state.referencePoll = setTimeout(loadReferenceStatus, 6000);
    }
  }

  function localDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function renderHistory() {
    const root = $('cropDiagnosisHistory');
    root.replaceChildren();
    safeText('cropHistoryCount', `${state.diagnoses.length} ${state.diagnoses.length === 1 ? 'report' : 'reports'}`);
    if (!state.diagnoses.length) {
      root.innerHTML = '<div class="cd-history-empty"><span><svg class="icon"><use href="#i-book"/></svg></span><b>No crop assessments saved</b><p>Your completed leaf assessments will appear here.</p></div>';
      return;
    }
    state.diagnoses.slice(0, 12).forEach(report => {
      const row = document.createElement('article'); row.className = 'cd-history-item';
      const text = document.createElement('div');
      const name = document.createElement('b'); name.textContent = report.title || 'Leaf assessment';
      const meta = document.createElement('small'); meta.textContent = `${localDate(report.created_at)} · ${report.assessment || 'Reference comparison'}`;
      text.append(name, meta);
      const button = document.createElement('button'); button.type = 'button'; button.textContent = 'View report'; button.addEventListener('click', () => { renderDiagnosis(report); $('cropResultHeading')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      row.append(text, button); root.appendChild(row);
    });
  }

  function parseDate(value) { const date = new Date(value || ''); return Number.isNaN(date.getTime()) ? null : date; }

  function renderContext(data) {
    const weatherCache = data?.weather_cache || {};
    const weather = weatherCache.weather || weatherCache;
    const current = weather?.current || {};
    if (current.temperature_2m != null) {
      const humidity = current.relative_humidity_2m == null ? '' : ` · ${Math.round(Number(current.relative_humidity_2m))}% RH`;
      safeText('cropContextWeather', `${Number(current.temperature_2m).toFixed(1)}°C${humidity} · saved weather`);
    } else safeText('cropContextWeather', 'No saved weather forecast for this farm');

    const soil = Array.isArray(data?.weather_soil_history) ? data.weather_soil_history : [];
    const cutoff = Date.now() - 30 * 86400000;
    const validSoil = soil.map(row => ({ date: parseDate(row.created_at || row.timestamp), value: Number(row.soil_moisture) }))
      .filter(row => row.date && row.date.getTime() >= cutoff && Number.isFinite(row.value) && row.value >= 0 && row.value <= 100);
    if (validSoil.length) {
      const avg = validSoil.reduce((sum, x) => sum + x.value, 0) / validSoil.length;
      validSoil.sort((a, b) => a.date - b.date);
      safeText('cropContextSoil', `${validSoil.length} saved readings · latest ${validSoil[validSoil.length - 1].value.toFixed(0)}% · 30-day avg ${avg.toFixed(0)}%`);
    } else safeText('cropContextSoil', 'No soil-moisture samples saved in the last 30 days');

    const cycles = Array.isArray(data?.watering_cycles) ? data.watering_cycles : [];
    const week = Date.now() - 7 * 86400000;
    const recent = cycles.filter(row => { const d = parseDate(row.started_at || row.ended_at); return d && d.getTime() >= week; });
    safeText('cropContextIrrigation', recent.length ? `${recent.length} watering cycles recorded in the last 7 days` : 'No watering cycles recorded in the last 7 days');
  }

  async function loadAccountContext() {
    if (!window.FarmVoiceAuth?.getSession()) return;
    try {
      const result = await api('/account/data');
      const data = result.data || {};
      renderContext(data);
      state.diagnoses = Array.isArray(data.crop_diagnoses) ? data.crop_diagnoses : [];
      localStorage.setItem(scopedKey(), JSON.stringify(state.diagnoses.slice(0, 40)));
      renderHistory();
    } catch (_) {
      let fallback = [];
      try { fallback = JSON.parse(localStorage.getItem(scopedKey()) || '[]'); } catch (_) {}
      state.diagnoses = Array.isArray(fallback) ? fallback : [];
      renderHistory();
      safeText('cropContextWeather', 'Could not read saved account weather');
      safeText('cropContextSoil', 'Could not read saved soil history');
      safeText('cropContextIrrigation', 'Could not read saved watering history');
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('The image could not be prepared for local processing.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(blob);
    });
  }

  async function prepareImage(file) {
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch (_) { throw new Error('The photograph could not be opened. Choose a standard JPG, PNG or WEBP image.'); }
    const max = 1024;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    let quality = .82;
    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    while (blob && blob.size > 1_100_000 && quality > .55) {
      quality -= .08;
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    }
    if (!blob || blob.size > 1_200_000) throw new Error('The resized photo is still too large. Try a smaller image or retake it closer to the leaf.');
    return blob;
  }

  function getSelectedSymptoms() {
    return [...document.querySelectorAll('.cd-symptom-input:checked')].map(input => input.value);
  }

  async function submitCrop() {
    if (!state.file || state.busy) return;
    if (!window.FarmVoiceAuth?.getSession()) {
      safeText('cropSubmitHint', 'Sign in to a farm account before saving an assessment.');
      return;
    }
    const crop = getSelectedCrop();
    const canFallback = crop.toLowerCase() === 'tomato' && state.referencesReady;
    if (!state.modelReady && !canFallback) {
      safeText('cropSubmitHint', 'Run Install_Crop_AI_Model.bat once to enable automatic and multi-crop screening.');
      return;
    }
    state.busy = true;
    updateSubmitAvailability();
    const button = $('submitCrop');
    const original = button.innerHTML;
    button.innerHTML = '<span class="cd-button-loading"></span> Screening leaf…';
    const statuses = { photo: 'Active', context: 'Waiting', model: 'Waiting', report: 'Waiting' };
    setProgress(true, statuses);
    try {
      const prepared = await prepareImage(state.file);
      const dataUrl = await blobToDataUrl(prepared);
      statuses.photo = 'Complete'; statuses.context = 'Active'; setProgress(true, statuses);
      // Send the latest account-scoped weather, soil and watering data before screening.
      try { await window.FarmVoiceApp?.syncAccountDataNow?.(); } catch (_) { /* The last successfully saved account context remains usable. */ }
      statuses.context = 'Complete'; statuses.model = 'Active'; setProgress(true, statuses);
      const response = await api('/crop/diagnose', {
        method: 'POST', body: {
          image_base64: dataUrl.split(',')[1],
          crop_type: crop,
          symptoms: getSelectedSymptoms(),
          notes: $('cropNotes').value.trim()
        }
      });
      statuses.model = 'Complete'; statuses.report = 'Active'; setProgress(true, statuses);
      renderDiagnosis(response.diagnosis);
      state.diagnoses = [response.diagnosis, ...state.diagnoses.filter(item => item.id !== response.diagnosis.id)].slice(0, 40);
      localStorage.setItem(scopedKey(), JSON.stringify(state.diagnoses));
      renderHistory();
      window.FarmVoiceApp?.syncAccountData?.();
      statuses.report = 'Complete'; setProgress(true, statuses);
      safeText('cropSubmitHint', 'Screening report saved to this farm account. Review the model limitations and confirm important findings locally.');
      updateContextAfterReport();
      $('cropResultHeading')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    } catch (error) {
      setProgress(false);
      showServiceError(error.message, error.status);
      safeText('cropSubmitHint', 'The screening could not be completed. Check the message below and retry.');
    } finally {
      state.busy = false;
      button.innerHTML = original;
      updateSubmitAvailability();
    }
  }

  function updateContextAfterReport() {
    loadAccountContext();
  }

  function renderUnsupportedCrop(crop) {
    const root = $('cropResult');
    root.innerHTML = `<div class="result-symbol"><svg class="icon"><use href="#i-warning"/></svg></div><div><span class="section-eyebrow">MODEL COVERAGE</span><h3>${escapeHTML(crop)} is outside the supported classes</h3><p>The local MobileNetV2 model supports 14 named crops and 38 PlantVillage classes. The tomato reference fallback cannot diagnose other crops. No disease label has been assigned; verify the plant type or seek local crop guidance.</p></div><span class="result-state">NOT CLASSIFIED</span>`;
  }

  function showServiceError(message, status) {
    const root = $('cropResult');
    root.innerHTML = `<div class="result-symbol"><svg class="icon"><use href="#i-warning"/></svg></div><div><span class="section-eyebrow">ASSESSMENT NOT COMPLETED</span><h3>${status === 503 ? 'Reference service is preparing' : 'Image review could not finish'}</h3><p>${escapeHTML(message)} No diagnosis was generated.</p></div><span class="result-state">RETRY</span>`;
  }

  function bind() {
    $('startCamera')?.addEventListener('click', startCamera);
    $('switchCamera')?.addEventListener('click', async () => { state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment'; await startCamera(); });
    $('capturePhoto')?.addEventListener('click', capturePhoto);
    $('stopCamera')?.addEventListener('click', () => stopCamera({ keepPhoto: true }));
    $('cropFile')?.addEventListener('change', event => { const file = event.target.files?.[0]; if (file) setPhoto(file); });
    $('clearPhoto')?.addEventListener('click', clearPhoto);
    $('submitCrop')?.addEventListener('click', submitCrop);
    $('retryCropLibrary')?.addEventListener('click', () => { $('retryCropLibrary').hidden = true; safeText('cropModelStatus', 'Retrying reference library preparation…'); loadReferenceStatus(); });
    $('cropType')?.addEventListener('change', () => { if ($('cropTypeCustom')) $('cropTypeCustom').hidden = $('cropType').value !== 'Other'; updateSubmitAvailability(); });
    $('cropTypeCustom')?.addEventListener('input', updateSubmitAvailability);
    $('downloadPhoto')?.addEventListener('click', () => {
      if (!state.file) return;
      const url = URL.createObjectURL(state.file);
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = state.file.name || `farmvoice-leaf-${Date.now()}.jpg`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
    });
    const drop = $('fileDrop');
    ['dragenter', 'dragover'].forEach(type => drop?.addEventListener(type, event => { event.preventDefault(); drop.classList.add('drag-over'); }));
    ['dragleave', 'drop'].forEach(type => drop?.addEventListener(type, event => { event.preventDefault(); drop.classList.remove('drag-over'); }));
    drop?.addEventListener('drop', event => { const file = event.dataTransfer?.files?.[0]; if (file) setPhoto(file); });
    window.addEventListener('pagehide', () => stopCamera({ keepPhoto: false }));
    window.addEventListener('farmvoice:authenticated', () => {
      const profile = window.FarmVoiceAuth?.getSession()?.profile;
      state.accountId = profile?.id || null;
      loadAccountContext();
    });
    window.addEventListener('farmvoice:signedout', () => {
      stopCamera({ keepPhoto: false });
      state.file = null; revokePhoto(); state.diagnoses = []; state.currentReport = null;
      renderHistory(); resetResult();
      safeText('cropContextWeather', 'Sign in to load farm weather');
      safeText('cropContextSoil', 'Sign in to load soil history');
      safeText('cropContextIrrigation', 'Sign in to load watering history');
    });
    // Crop page navigation is managed by app.js; close the hardware camera when leaving.
    window.addEventListener('hashchange', () => { if (location.hash !== '#crop') stopCamera({ keepPhoto: true }); });
  }

  async function init() {
    await (window.FarmVoiceAuth?.ready || Promise.resolve());
    bind();
    await loadReferenceStatus();
    if (window.FarmVoiceAuth?.getSession()) {
      state.accountId = window.FarmVoiceAuth.getSession().profile.id;
      await loadAccountContext();
    }
    updateSubmitAvailability();
  }

  window.FarmVoiceCropDoctor = {
    stopCamera,
    reload: () => Promise.all([loadReferenceStatus(), loadAccountContext()]),
    getCurrentReport: () => state.currentReport ? structuredClone(state.currentReport) : null
  };
  init().catch(error => {
    safeText('cropModelStatus', `Crop Doctor could not start: ${error.message}`);
  });
})();
