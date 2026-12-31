'use strict';

(() => {
  const ROOM_ID_RE = /^[a-z0-9]{4}-[a-z0-9]{4}$/;

  const $ = (id) => document.getElementById(id);

  const views = {
    home: $('view-home'),
    lobby: $('view-lobby'),
    call: $('view-call'),
  };

  const state = {
    mode: 'p2p',
    livekitUrl: null,
    maxPeers: 20,
    lkRoom: null,
    roomId: null,
    selfPeerId: null,
    displayName: localStorage.getItem('sozvon_name') || '',
    iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
    localStream: null,
    screenStream: null,
    micEnabled: true,
    camEnabled: true,
    screenSharing: false,
    hasAudioTrack: false,
    hasVideoTrack: false,
    handRaised: false,
    focusedTileId: null,
    ws: null,
    /** @type {Map<string, { pc: RTCPeerConnection, name: string, state: { mic: boolean, cam: boolean, screen: boolean }, stream: MediaStream, pendingIce: RTCIceCandidateInit[], makingOffer: boolean, ignoreOffer: boolean, isPolite: boolean }>} */
    peers: new Map(),
    chatOpen: false,
    unreadChat: false,
    notesActive: false,
    recognition: null,
    transcriptEntries: [],
    callStartedAt: null,
    timerHandle: null,
    // Recording state
    isRecording: false,
    recorder: null,
    recChunks: [],
    recCanvas: null,
    recCtx: null,
    recRaf: null,
    recAudioCtx: null,
    recAudioDest: null,
    recAudioSources: new Map(),
    recStartedAt: null,
    recTimerHandle: null,
  };

  let toastTimer = null;
  let lastRecording = null;
  let lastSavedUri = '';
  let uiAudioCtx = null;

  function playUiSound(kind) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!uiAudioCtx) uiAudioCtx = new AudioCtx();
      if (uiAudioCtx.state === 'suspended') {
        uiAudioCtx.resume().catch(() => {});
      }
      const ctx = uiAudioCtx;
      const now = ctx.currentTime;

      const beep = (freq, start, dur, peak = 0.08, type = 'sine') => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + start);
        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(peak, now + start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.02);
      };

      if (kind === 'rec-start') {
        // Warm ascending double chime
        beep(523.25, 0, 0.14, 0.09, 'sine');
        beep(659.25, 0.11, 0.22, 0.1, 'sine');
      } else if (kind === 'msg-sent') {
        // Subtle tactile send tick
        beep(680, 0, 0.075, 0.06, 'triangle');
      } else if (kind === 'msg-received') {
        // Soft incoming notification chime
        beep(587.33, 0, 0.11, 0.075, 'sine');
        beep(880, 0.09, 0.18, 0.07, 'sine');
      } else if (kind === 'hand-raise') {
        // Gentle attention ping when someone raises a hand
        beep(740, 0, 0.09, 0.065, 'sine');
        beep(987.77, 0.08, 0.15, 0.06, 'sine');
      }
    } catch {
      // Non-fatal if browser blocks audio
    }
  }

  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
  }

  function setRecCardStatus(text, isError = false) {
    const status = $('rec-ready-status');
    if (!status) return;
    if (!text) {
      status.hidden = true;
      status.textContent = '';
      status.classList.remove('is-error');
      return;
    }
    status.textContent = text;
    status.classList.toggle('is-error', isError);
    status.hidden = false;
  }

  function saveBlobToDevice(blob, filename) {
    const dlBtn = $('btn-rec-download');
    const openBtn = $('btn-rec-open');
    if (dlBtn) {
      dlBtn.disabled = true;
      dlBtn.textContent = 'Сохраняем…';
    }

    if (window.SozvonAndroid && typeof window.SozvonAndroid.saveBase64File === 'function') {
      setRecCardStatus('Сохраняем в папку «Загрузки»…');
      const reader = new FileReader();
      reader.onloadend = () => {
        try {
          const result = String(reader.result || '');
          const b64Idx = result.indexOf(';base64,');
          const b64 = b64Idx !== -1 ? result.slice(b64Idx + 8) : (result.includes(',') ? result.split(',').pop() : result);
          const resp = String(window.SozvonAndroid.saveBase64File(b64, filename, blob.type || 'video/mp4') || '');
          if (resp.startsWith('OK:')) {
            lastSavedUri = resp.slice(3);
            setRecCardStatus(`Сохранено в папку «Загрузки (Downloads)».`);
            if (dlBtn) dlBtn.hidden = true;
            if (openBtn) {
              openBtn.textContent = 'Посмотреть запись';
              openBtn.hidden = false;
            }
            const folderBtn = $('btn-rec-folder');
            if (folderBtn) folderBtn.hidden = false;
          } else {
            setRecCardStatus(`Ошибка сохранения (${resp || 'неизвестно'}). Попробуйте «Поделиться».`, true);
            if (dlBtn) {
              dlBtn.disabled = false;
              dlBtn.textContent = 'Попробовать снова';
            }
          }
        } catch (err) {
          setRecCardStatus(`Ошибка сохранения: ${err?.message || 'попробуйте «Поделиться»'}`, true);
          if (dlBtn) {
            dlBtn.disabled = false;
            dlBtn.textContent = 'Попробовать снова';
          }
        }
      };
      reader.onerror = () => {
        setRecCardStatus('Ошибка чтения файла — попробуйте «Поделиться».', true);
        if (dlBtn) {
          dlBtn.disabled = false;
          dlBtn.textContent = 'Сохранить файл';
        }
      };
      reader.readAsDataURL(blob);
      return;
    }

    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setRecCardStatus(`Файл отправлен в «Загрузки» браузера: ${filename}`);
      if (dlBtn) dlBtn.hidden = true;
      if (openBtn) {
        openBtn.textContent = 'Посмотреть запись';
        openBtn.hidden = false;
      }
    } catch (err) {
      setRecCardStatus(`Не удалось скачать автоматически: ${err?.message || 'ошибка'}`, true);
      if (dlBtn) {
        dlBtn.disabled = false;
        dlBtn.textContent = 'Сохранить файл';
      }
    }
  }

  let previewBlobUrl = '';

  function showRecordingReadyCard(blob, filename) {
    lastRecording = { blob, filename };
    lastSavedUri = '';
    const card = $('rec-ready-card');
    const meta = $('rec-ready-meta');
    const dlBtn = $('btn-rec-download');
    const openBtn = $('btn-rec-open');
    const folderBtn = $('btn-rec-folder');
    const shareBtn = $('btn-rec-share');
    const previewVideo = $('rec-preview-video');
    if (previewBlobUrl) {
      URL.revokeObjectURL(previewBlobUrl);
      previewBlobUrl = '';
    }
    if (previewVideo) {
      previewVideo.hidden = true;
      previewVideo.removeAttribute('src');
    }
    if (meta) meta.textContent = `${filename} · ${formatBytes(blob.size)}`;
    const hint = $('rec-ready-hint');
    if (hint) {
      const isApp = Boolean(window.SozvonAndroid && typeof window.SozvonAndroid.saveBase64File === 'function');
      hint.textContent = isApp
        ? 'Файл сохраняется в папку «Загрузки (Downloads)».'
        : 'Нажмите «Сохранить файл», чтобы скачать запись в папку «Загрузки» браузера.';
    }
    if (dlBtn) {
      dlBtn.hidden = false;
      dlBtn.disabled = false;
      dlBtn.textContent = 'Сохранить файл';
    }
    if (openBtn) openBtn.hidden = true;
    if (folderBtn) folderBtn.hidden = true;
    setRecCardStatus('');
    if (shareBtn) {
      let canShare = false;
      try {
        const testFile = new File([blob], filename, { type: blob.type || 'video/webm' });
        canShare = Boolean(navigator.canShare && navigator.canShare({ files: [testFile] }));
      } catch {
        canShare = false;
      }
      shareBtn.hidden = !canShare;
    }
    if (card) card.hidden = false;
  }

  function hideRecordingReadyCard() {
    const card = $('rec-ready-card');
    const previewVideo = $('rec-preview-video');
    if (previewVideo) {
      previewVideo.pause();
      previewVideo.hidden = true;
      previewVideo.removeAttribute('src');
    }
    if (previewBlobUrl) {
      URL.revokeObjectURL(previewBlobUrl);
      previewBlobUrl = '';
    }
    if (card) card.hidden = true;
  }

  $('btn-rec-close')?.addEventListener('click', hideRecordingReadyCard);
  $('btn-rec-download')?.addEventListener('click', () => {
    if (lastRecording) saveBlobToDevice(lastRecording.blob, lastRecording.filename);
  });
  $('btn-rec-open')?.addEventListener('click', () => {
    const previewVideo = $('rec-preview-video');
    if (lastRecording && previewVideo) {
      if (!previewBlobUrl) {
        previewBlobUrl = URL.createObjectURL(lastRecording.blob);
      }
      previewVideo.src = previewBlobUrl;
      previewVideo.hidden = false;
      previewVideo.play().catch(() => {});
    }
  });
  $('btn-rec-folder')?.addEventListener('click', () => {
    if (window.SozvonAndroid && typeof window.SozvonAndroid.openDownloadsFolder === 'function') {
      window.SozvonAndroid.openDownloadsFolder();
      return;
    }
    if (window.SozvonAndroid && typeof window.SozvonAndroid.openSavedFile === 'function') {
      window.SozvonAndroid.openSavedFile('');
      return;
    }
    showToast('На телефоне: «Мои файлы» → «Загрузки» (Downloads). На ПК: Ctrl + J.');
  });
  $('btn-rec-share')?.addEventListener('click', async () => {
    if (!lastRecording) return;
    if (!navigator.share) {
      showToast('Браузер не поддерживает «Поделиться» — файл лежит в папке «Загрузки».');
      return;
    }
    try {
      const file = new File([lastRecording.blob], lastRecording.filename, {
        type: lastRecording.blob.type || 'video/webm',
      });
      await navigator.share({ files: [file], title: lastRecording.filename });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      showToast('Этот браузер не даёт отправить .webm напрямую — файл уже сохранён в папке «Загрузки».');
    }
  });

  function showToast(text) {
    const el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2400);
  }

  function showView(name) {
    Object.entries(views).forEach(([key, el]) => {
      el.hidden = key !== name;
    });
  }

  function setBanner(text) {
    const el = $('call-banner');
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.hidden = false;
  }

  function setIcon(button, iconId) {
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', `#${iconId}`);
  }

  function getRoomUrl(roomId) {
    return `${window.location.origin}/r/${roomId}`;
  }

  async function copyRoomLink(roomId) {
    const url = getRoomUrl(roomId);
    try {
      await navigator.clipboard.writeText(url);
      showToast('Ссылка скопирована');
    } catch {
      window.prompt('Скопируйте ссылку на комнату:', url);
    }
  }

  function initialLetter(name) {
    const trimmed = (name || 'Г').trim();
    return trimmed ? trimmed[0].toUpperCase() : 'Г';
  }

  function parseRoomFromUrl() {
    const match = window.location.pathname.match(/^\/r\/([a-z0-9-]+)\/?$/i);
    if (match && ROOM_ID_RE.test(match[1].toLowerCase())) {
      return match[1].toLowerCase();
    }
    return null;
  }

  function extractRoomId(raw) {
    const cleaned = (raw || '').trim();
    const urlMatch = cleaned.match(/\/r\/([a-z0-9]{4}-[a-z0-9]{4})/i);
    if (urlMatch) return urlMatch[1].toLowerCase();
    const code = cleaned.toLowerCase();
    return ROOM_ID_RE.test(code) ? code : null;
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const data = await res.json();
        if (data.mode === 'livekit' && data.livekitUrl && window.LivekitClient) {
          state.mode = 'livekit';
          state.livekitUrl = data.livekitUrl;
        } else {
          state.mode = 'p2p';
        }
        if (Number(data.maxPeers) > 0) {
          state.maxPeers = Number(data.maxPeers);
        }
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          state.iceServers = data.iceServers;
        }
      }
    } catch {
      // Fallback to default Google STUN / P2P
    }
    const brandSub = $('brand-sub');
    const heroMax = $('hero-max-peers');
    const factMax = $('fact-max-peers');
    const callMax = $('call-max-peers');
    if (brandSub) {
      brandSub.textContent = 'Бесплатно · До 20 человек';
    }
    if (heroMax) heroMax.textContent = String(state.maxPeers);
    if (factMax) factMax.textContent = `До ${state.maxPeers} участников в комнате`;
    if (callMax) callMax.textContent = String(state.maxPeers);
  }

  async function fetchRoomOccupancy(roomId) {
    const occupancy = $('lobby-occupancy');
    const errorEl = $('lobby-error');
    const joinBtn = $('btn-join-call');
    errorEl.hidden = true;
    joinBtn.disabled = false;

    if (state.mode === 'livekit') {
      occupancy.textContent = `Комната готова — до ${state.maxPeers} участников.`;
      return;
    }

    try {
      const res = await fetch(`/api/rooms/${roomId}`);
      if (!res.ok) {
        occupancy.textContent = 'Не удалось проверить комнату';
        return;
      }
      const data = await res.json();
      if (data.count === 0) {
        occupancy.textContent = 'В комнате пока никого нет — вы будете первым.';
      } else if (data.count >= data.maxPeers) {
        occupancy.textContent = `Комната заполнена (${data.count}/${data.maxPeers}).`;
        errorEl.textContent = 'Свободных мест нет. Создайте новую комнату на главной.';
        errorEl.hidden = false;
        joinBtn.disabled = true;
      } else {
        occupancy.textContent = `Сейчас в комнате: ${data.count} из ${data.maxPeers}.`;
      }
    } catch {
      occupancy.textContent = 'Комната готова к подключению.';
    }
  }

  function updateMediaButtons() {
    const micOn = state.micEnabled && state.hasAudioTrack;
    const camOn = state.camEnabled && state.hasVideoTrack;

    const lobbyMic = $('btn-lobby-mic');
    const lobbyCam = $('btn-lobby-cam');
    const callMic = $('btn-call-mic');
    const callCam = $('btn-call-cam');
    const callScreen = $('btn-call-screen');

    lobbyMic.classList.toggle('is-off', !micOn);
    lobbyMic.setAttribute('aria-pressed', String(micOn));
    setIcon(lobbyMic, micOn ? 'i-mic' : 'i-mic-off');

    lobbyCam.classList.toggle('is-off', !camOn);
    lobbyCam.setAttribute('aria-pressed', String(camOn));
    setIcon(lobbyCam, camOn ? 'i-video' : 'i-video-off');

    callMic.classList.toggle('is-off', !micOn);
    callMic.setAttribute('aria-pressed', String(micOn));
    setIcon(callMic, micOn ? 'i-mic' : 'i-mic-off');

    callCam.classList.toggle('is-off', !camOn);
    callCam.setAttribute('aria-pressed', String(camOn));
    setIcon(callCam, camOn ? 'i-video' : 'i-video-off');

    callScreen.classList.toggle('is-active', state.screenSharing);
    callScreen.setAttribute('aria-pressed', String(state.screenSharing));
    setIcon(callScreen, state.screenSharing ? 'i-monitor-off' : 'i-monitor-up');

    const screenBar = $('call-screen-bar');
    if (screenBar) screenBar.hidden = !state.screenSharing;

    const callHand = $('btn-call-hand');
    if (callHand) {
      callHand.classList.toggle('is-active', state.handRaised);
      callHand.setAttribute('aria-pressed', String(state.handRaised));
    }

    const lobbyVideo = $('lobby-video');
    const lobbyPlaceholder = $('lobby-placeholder');
    lobbyPlaceholder.hidden = camOn;
    lobbyVideo.hidden = !camOn;
  }

  async function initLocalMedia() {
    if (state.localStream) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('lobby-media-note').textContent = 'Браузер не даёт доступ к камере — можно войти в чат';
      state.micEnabled = false;
      state.camEnabled = false;
      updateMediaButtons();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      attachLocalStream(stream);
      return;
    } catch {
      // Retry audio-only
    }

    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      attachLocalStream(audioStream);
      $('lobby-media-note').textContent = 'Камера недоступна — подключение с микрофоном';
      return;
    } catch {
      state.hasAudioTrack = false;
      state.hasVideoTrack = false;
      state.micEnabled = false;
      state.camEnabled = false;
      $('lobby-media-note').textContent = 'Нет доступа к камере и микрофону — можно войти как слушатель и писать в чат';
      updateMediaButtons();
    }
  }

  function attachLocalStream(stream) {
    state.localStream = stream;
    state.hasAudioTrack = stream.getAudioTracks().length > 0;
    state.hasVideoTrack = stream.getVideoTracks().length > 0;
    state.micEnabled = state.hasAudioTrack;
    state.camEnabled = state.hasVideoTrack;
    $('lobby-video').srcObject = stream;
    updateMediaButtons();
  }

  function stopLocalMedia() {
    if (state.screenStream) {
      state.screenStream.getTracks().forEach((t) => t.stop());
      state.screenStream = null;
      state.screenSharing = false;
    }
    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => t.stop());
      state.localStream = null;
    }
    state.hasAudioTrack = false;
    state.hasVideoTrack = false;
    $('lobby-video').srcObject = null;
  }

  async function openLobby(roomId) {
    state.roomId = roomId;
    window.history.pushState({}, '', `/r/${roomId}`);
    $('lobby-room-label').textContent = roomId;
    $('input-display-name').value = state.displayName;
    $('lobby-avatar').textContent = initialLetter(state.displayName || 'Г');
    showView('lobby');
    await Promise.all([fetchRoomOccupancy(roomId), initLocalMedia()]);
  }

  function goHome() {
    leaveCall(false);
    stopLocalMedia();
    state.roomId = null;
    window.history.pushState({}, '', '/');
    $('home-error').hidden = true;
    showView('home');
  }

  function sendWs(payload) {
    if (state.mode === 'livekit' && state.lkRoom && state.lkRoom.localParticipant) {
      try {
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        state.lkRoom.localParticipant.publishData(bytes, { reliable: true }).catch(() => {});
      } catch {
        // ignore
      }
      return;
    }
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  function sendMediaState() {
    sendWs({
      type: 'state',
      state: {
        mic: state.micEnabled && state.hasAudioTrack,
        cam: state.camEnabled && state.hasVideoTrack,
        screen: state.screenSharing,
        recording: state.isRecording,
        hand: state.handRaised,
      },
    });
  }

  function toggleHand() {
    state.handRaised = !state.handRaised;
    if (state.handRaised) {
      playUiSound('hand-raise');
      showToast('Вы подняли руку');
    }
    updateMediaButtons();
    refreshTile('local');
    sendMediaState();
  }

  function updateRecordingIndicator() {
    const recBtn = $('btn-call-rec');
    const recBtnLabel = $('btn-call-rec-label');
    const recBar = $('call-rec-bar');
    const recBarLabel = $('call-rec-label');
    const recBarStop = $('btn-rec-bar-stop');

    recBtn.classList.toggle('is-recording', state.isRecording);
    recBtn.setAttribute('aria-pressed', String(state.isRecording));
    setIcon(recBtn, state.isRecording ? 'i-square' : 'i-disc');
    if (recBtnLabel) recBtnLabel.textContent = state.isRecording ? 'Стоп' : 'Запись';

    const remoteRecording = Array.from(state.peers.values()).some((p) => p.state && p.state.recording);
    if (state.isRecording) {
      if (recBar) recBar.hidden = false;
      if (recBarStop) recBarStop.hidden = false;
      const elapsed = state.recStartedAt ? Math.floor((Date.now() - state.recStartedAt) / 1000) : 0;
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      const kb = state.recBytes ? ` · ${formatBytes(state.recBytes)}` : '';
      if (recBarLabel) recBarLabel.textContent = `Идёт запись  ${mins}:${secs}${kb}`;
    } else if (remoteRecording) {
      if (recBar) recBar.hidden = false;
      if (recBarStop) recBarStop.hidden = true;
      if (recBarLabel) recBarLabel.textContent = 'Идёт запись у участника';
    } else {
      if (recBar) recBar.hidden = true;
    }
  }

  function connectAudioSourceForRecording(key, stream) {
    if (!state.recAudioCtx || !state.recAudioDest || !stream) return;
    const prev = state.recAudioSources.get(key);
    if (prev) {
      try { prev.disconnect(); } catch { /* ignore */ }
      state.recAudioSources.delete(key);
    }
    if (stream.getAudioTracks().length === 0) return;
    try {
      const src = state.recAudioCtx.createMediaStreamSource(stream);
      src.connect(state.recAudioDest);
      state.recAudioSources.set(key, src);
    } catch {
      // Ignore if track not ready
    }
  }

  function disconnectAudioSourceForRecording(key) {
    const prev = state.recAudioSources.get(key);
    if (!prev) return;
    try { prev.disconnect(); } catch { /* ignore */ }
    state.recAudioSources.delete(key);
  }

  function drawCoverVideo(ctx, video, x, y, w, h, mirror, contain) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return false;

    const targetRatio = w / h;
    const srcRatio = vw / vh;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    if (contain) {
      let dw = w;
      let dh = h;
      if (srcRatio > targetRatio) {
        dh = w / srcRatio;
      } else {
        dw = h * srcRatio;
      }
      ctx.fillStyle = '#08090c';
      ctx.fillRect(x, y, w, h);
      ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    } else {
      let sx = 0;
      let sy = 0;
      let sw = vw;
      let sh = vh;
      if (srcRatio > targetRatio) {
        sw = vh * targetRatio;
        sx = (vw - sw) / 2;
      } else {
        sh = vw / targetRatio;
        sy = (vh - sh) / 2;
      }
      if (mirror) {
        ctx.translate(x + w, y);
        ctx.scale(-1, 1);
        ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
      } else {
        ctx.drawImage(video, sx, sy, sw, sh, x, y, w, h);
      }
    }
    ctx.restore();
    return true;
  }

  function renderRecordingFrame() {
    if (!state.isRecording || !state.recCtx || !state.recCanvas) return;
    const ctx = state.recCtx;
    const W = state.recCanvas.width;
    const H = state.recCanvas.height;

    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, W, H);

    const tiles = [
      {
        id: 'local',
        name: `${state.displayName} (вы)`,
        mirror: !state.screenSharing,
        contain: state.screenSharing,
        showVideo: state.screenSharing || (state.camEnabled && state.hasVideoTrack),
      },
      ...Array.from(state.peers.values()).map((p) => ({
        id: p.id,
        name: p.name,
        mirror: false,
        contain: Boolean(p.state.screen),
        showVideo: Boolean(p.state.screen || p.state.cam),
      })),
    ].slice(0, 4);

    const pad = 16;
    const gap = 14;
    const cols = tiles.length === 1 ? 1 : 2;
    const rows = tiles.length <= 2 ? 1 : 2;
    const cellW = (W - pad * 2 - gap * (cols - 1)) / cols;
    const cellH = (H - pad * 2 - gap * (rows - 1)) / rows;

    tiles.forEach((t, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cellW + gap);
      const y = pad + row * (cellH + gap);

      ctx.fillStyle = '#16191e';
      ctx.fillRect(x, y, cellW, cellH);

      const tileEl = document.getElementById(`tile-${t.id}`);
      const videoEl = tileEl ? tileEl.querySelector('video') : null;
      let drawn = false;
      if (t.showVideo && videoEl && videoEl.readyState >= 2) {
        drawn = drawCoverVideo(ctx, videoEl, x, y, cellW, cellH, t.mirror, t.contain);
      }

      if (!drawn) {
        ctx.fillStyle = '#2b3038';
        ctx.beginPath();
        ctx.arc(x + cellW / 2, y + cellH / 2, 42, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f7f6f2';
        ctx.font = '600 34px "Source Serif 4", Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initialLetter(t.name), x + cellW / 2, y + cellH / 2 + 2);
      }

      // Name pill
      ctx.font = '600 16px "Golos Text", sans-serif';
      const label = t.name.slice(0, 28);
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(24, 26, 31, 0.82)';
      ctx.fillRect(x + 12, y + cellH - 40, tw + 20, 28);
      ctx.fillStyle = '#f7f6f2';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 22, y + cellH - 26);
    });

    state.recRaf = requestAnimationFrame(renderRecordingFrame);
  }

  function pickRecordingMimeType() {
    const isAndroid = /Android/i.test(navigator.userAgent || '');
    const candidates = isAndroid
      ? [
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4',
          'video/webm;codecs=vp8,opus',
          'video/webm',
          'video/webm;codecs=vp9,opus',
        ]
      : [
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm',
        ];
    for (const type of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  }

  async function startRecording() {
    if (state.isRecording) return;
    if (!window.MediaRecorder) {
      showToast('Браузер не поддерживает запись звонка');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      showToast('Не удалось запустить запись');
      return;
    }

    const isAndroid = /Android/i.test(navigator.userAgent || '');
    const canvasStream = canvas.captureStream(24);
    const tracks = [...canvasStream.getVideoTracks()];

    // Mix local + remote audio.
    // On Android WebView, AudioContext destinations may stay silent/suspended and stall MediaRecorder muxing;
    // use a direct cloned mic track when solo, and await audioCtx.resume() when mixing multiple peers.
    const soloWithMic =
      isAndroid &&
      state.peers.size === 0 &&
      state.localStream &&
      state.localStream.getAudioTracks().length > 0;

    if (soloWithMic) {
      try {
        tracks.push(state.localStream.getAudioTracks()[0].clone());
      } catch {
        // fallback to video-only
      }
    } else {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        const dest = audioCtx.createMediaStreamDestination();
        state.recAudioCtx = audioCtx;
        state.recAudioDest = dest;
        state.recAudioSources = new Map();

        if (state.localStream) {
          connectAudioSourceForRecording('local', state.localStream);
        }
        for (const peer of state.peers.values()) {
          connectAudioSourceForRecording(peer.id, peer.stream);
        }
        if (audioCtx.state === 'running' && dest.stream.getAudioTracks().length > 0) {
          tracks.push(...dest.stream.getAudioTracks());
        }
      } catch {
        // Fallback: video-only recording if AudioContext unavailable
      }
    }

    // Direct camera+mic fallback on Android solo calls if canvas capture produces nothing
    let combinedStream = new MediaStream(tracks);
    if (isAndroid && state.peers.size === 0 && !state.screenSharing && state.localStream) {
      const vTracks = state.localStream.getVideoTracks();
      const aTracks = state.localStream.getAudioTracks();
      if (vTracks.length > 0) {
        const directTracks = [vTracks[0].clone()];
        if (aTracks.length > 0) directTracks.push(aTracks[0].clone());
        combinedStream = new MediaStream(directTracks);
      }
    }

    const preferredMime = pickRecordingMimeType();
    let mimeType = preferredMime;
    let recorder;
    try {
      const opts = mimeType
        ? (isAndroid ? { mimeType } : { mimeType, videoBitsPerSecond: 2200000 })
        : undefined;
      recorder = opts ? new MediaRecorder(combinedStream, opts) : new MediaRecorder(combinedStream);
    } catch {
      try {
        mimeType = '';
        recorder = new MediaRecorder(combinedStream);
      } catch (err) {
        showToast(`Ошибка записи: ${err?.message || 'не поддерживается'}`);
        return;
      }
    }

    const localChunks = [];
    let localBytes = 0;
    const localAudioCtx = state.recAudioCtx;
    const localAudioSources = state.recAudioSources;
    const usesDirectClones = combinedStream.getVideoTracks()[0] !== canvasStream.getVideoTracks()[0];
    state.recChunks = localChunks;
    state.recCanvas = canvas;
    state.recCtx = ctx;
    state.recorder = recorder;
    state.isRecording = true;
    state.recStartedAt = Date.now();
    state.recBytes = 0;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        localChunks.push(e.data);
        localBytes += e.data.size;
        state.recBytes = localBytes;
      }
    };

    recorder.onerror = (e) => {
      const msg = e?.error?.message || 'ошибка MediaRecorder';
      showToast(`Запись прервана: ${msg}`);
      stopRecording();
    };

    recorder.onstop = () => {
      if (state.recRaf) {
        cancelAnimationFrame(state.recRaf);
        state.recRaf = null;
      }
      if (usesDirectClones) {
        combinedStream.getTracks().forEach((t) => {
          try { t.stop(); } catch { /* ignore */ }
        });
      }
      if (localAudioSources) {
        localAudioSources.forEach((src) => {
          try { src.disconnect(); } catch { /* ignore */ }
        });
        localAudioSources.clear();
      }
      if (localAudioCtx) {
        localAudioCtx.close().catch(() => {});
      }
      if (state.recAudioCtx === localAudioCtx) {
        state.recAudioCtx = null;
        state.recAudioDest = null;
      }
      state.recCanvas = null;
      state.recCtx = null;
      state.recBytes = 0;

      const actualMime = mimeType || recorder.mimeType || 'video/webm';
      const isMp4 = actualMime.toLowerCase().includes('mp4');
      const ext = isMp4 ? 'mp4' : 'webm';
      const blob = new Blob(localChunks, { type: actualMime });
      if (blob.size > 0) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const filename = `sozvon-${state.roomId || 'call'}-${stamp}.${ext}`;
        if (window.SozvonAndroid && typeof window.SozvonAndroid.saveBase64File === 'function') {
          saveBlobToDevice(blob, filename);
        }
        showRecordingReadyCard(blob, filename);
      } else {
        showToast(`Запись пуста (${mimeType || 'default'}, ${usesDirectClones ? 'direct' : 'canvas'})`);
      }
    };

    if (!usesDirectClones) {
      renderRecordingFrame();
    }
    try {
      recorder.start(250);
    } catch (err) {
      stopRecording();
      showToast(`Не удалось стартовать запись: ${err?.message || 'ошибка'}`);
      return;
    }

    clearInterval(state.recTimerHandle);
    state.recTimerHandle = setInterval(updateRecordingIndicator, 1000);
    updateRecordingIndicator();
    sendMediaState();
    playUiSound('rec-start');
    showToast('Запись началась');
  }

  function stopRecording() {
    if (!state.isRecording) return;
    state.isRecording = false;
    clearInterval(state.recTimerHandle);
    state.recTimerHandle = null;
    state.recStartedAt = null;
    const activeRecorder = state.recorder;
    state.recorder = null;
    if (activeRecorder && activeRecorder.state !== 'inactive') {
      // Do NOT close AudioContext or call requestData() synchronously before stop();
      // cleanup happens inside recorder.onstop once Chromium finishes flushing the final chunk.
      try {
        activeRecorder.stop();
      } catch {
        // ignore
      }
    }
    updateRecordingIndicator();
    sendMediaState();
  }

  function toggleRecording() {
    if (state.isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  }

  async function toggleMic() {
    if (!state.hasAudioTrack) {
      showToast('Микрофон не подключён');
      return;
    }
    state.micEnabled = !state.micEnabled;
    if (state.mode === 'livekit' && state.lkRoom && state.lkRoom.localParticipant) {
      try {
        await state.lkRoom.localParticipant.setMicrophoneEnabled(state.micEnabled);
      } catch {
        // fallback to track toggle
      }
    }
    if (state.localStream) {
      state.localStream.getAudioTracks().forEach((t) => {
        t.enabled = state.micEnabled;
      });
    }
    updateMediaButtons();
    refreshTile('local');
    sendMediaState();
  }

  async function toggleCam() {
    if (!state.hasVideoTrack) {
      showToast('Камера не подключена');
      return;
    }
    state.camEnabled = !state.camEnabled;
    if (state.mode === 'livekit' && state.lkRoom && state.lkRoom.localParticipant) {
      try {
        await state.lkRoom.localParticipant.setCameraEnabled(state.camEnabled);
      } catch {
        // fallback to track toggle
      }
    }
    if (state.localStream) {
      state.localStream.getVideoTracks().forEach((t) => {
        t.enabled = state.camEnabled;
      });
    }
    updateMediaButtons();
    refreshTile('local');
    sendMediaState();
  }

  async function replaceVideoTrackForAllPeers(newTrack) {
    for (const peer of state.peers.values()) {
      const sender = peer.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) {
        await sender.replaceTrack(newTrack);
      } else if (newTrack) {
        peer.pc.addTrack(newTrack, state.screenStream || state.localStream);
      }
    }
  }

  function syncLkLocalScreenPreview() {
    if (!state.lkRoom || !state.lkRoom.localParticipant || !window.LivekitClient) return;
    const pub = state.lkRoom.localParticipant.getTrackPublication(window.LivekitClient.Track.Source.ScreenShare);
    const mediaTrack = pub && pub.track ? pub.track.mediaStreamTrack : null;
    if (mediaTrack) {
      state.screenStream = new MediaStream([mediaTrack]);
      state.screenSharing = true;
    } else {
      state.screenStream = null;
      state.screenSharing = false;
    }
    updateMediaButtons();
    refreshTile('local');
    sendMediaState();
  }

  async function toggleScreenShare() {
    if (state.mode === 'livekit' && state.lkRoom && state.lkRoom.localParticipant) {
      const next = !state.screenSharing;
      try {
        await state.lkRoom.localParticipant.setScreenShareEnabled(next);
        syncLkLocalScreenPreview();
        if (next && !state.screenSharing) {
          // Wait briefly if track publication event lags a tick
          setTimeout(syncLkLocalScreenPreview, 250);
        }
      } catch {
        showToast(next ? 'Показ экрана отменён' : 'Не удалось остановить показ экрана');
      }
      return;
    }

    if (state.screenSharing) {
      await stopScreenShare();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      showToast('Этот браузер не поддерживает показ экрана');
      return;
    }

    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screenStream.getVideoTracks()[0];
      state.screenStream = screenStream;
      state.screenSharing = true;

      screenTrack.addEventListener('ended', () => {
        stopScreenShare();
      });

      await replaceVideoTrackForAllPeers(screenTrack);
      updateMediaButtons();
      refreshTile('local');
      sendMediaState();
    } catch {
      showToast('Показ экрана отменён');
    }
  }

  async function stopScreenShare() {
    if (!state.screenSharing && !state.screenStream) return;
    if (state.screenStream) {
      state.screenStream.getTracks().forEach((t) => t.stop());
      state.screenStream = null;
    }
    state.screenSharing = false;
    const camTrack = state.localStream ? state.localStream.getVideoTracks()[0] || null : null;
    await replaceVideoTrackForAllPeers(camTrack);
    updateMediaButtons();
    refreshTile('local');
    sendMediaState();
  }

  function setFocusedTile(tileId) {
    const stage = $('video-stage');
    if (!stage) return;
    if (tileId && !document.getElementById(`tile-${tileId}`)) {
      tileId = null;
    }
    state.focusedTileId = state.focusedTileId === tileId ? null : tileId;
    const allTiles = stage.querySelectorAll('.video-tile');
    allTiles.forEach((tile) => {
      const isFocused = state.focusedTileId && tile.id === `tile-${state.focusedTileId}`;
      tile.classList.toggle('is-focused', Boolean(isFocused));
      const hint = tile.querySelector('.tile-expand-hint');
      if (hint) {
        hint.textContent = isFocused ? 'Свернуть' : 'На весь экран';
      }
    });
    const hasFocus = Boolean(state.focusedTileId);
    stage.classList.toggle('has-focus', hasFocus);
    stage.classList.toggle('has-strip', hasFocus && allTiles.length > 1);
  }

  function updateStageLayout() {
    const stage = $('video-stage');
    const count = 1 + state.peers.size;
    stage.dataset.count = count <= 4 ? String(count) : 'many';
    $('call-peer-count').textContent = String(count);
    if (state.focusedTileId && !document.getElementById(`tile-${state.focusedTileId}`)) {
      state.focusedTileId = null;
    }
    const hasFocus = Boolean(state.focusedTileId);
    stage.classList.toggle('has-focus', hasFocus);
    stage.classList.toggle('has-strip', hasFocus && count > 1);
  }

  function createTileElement(id, label, isLocal) {
    const tile = document.createElement('div');
    tile.className = `video-tile${isLocal ? ' is-local' : ''}`;
    tile.id = `tile-${id}`;
    tile.setAttribute('role', 'button');
    tile.setAttribute('tabindex', '0');
    tile.setAttribute('aria-label', `Развернуть окно: ${label}`);
    tile.addEventListener('click', () => setFocusedTile(id));
    tile.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setFocusedTile(id);
      }
    });

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = isLocal;

    const placeholder = document.createElement('div');
    placeholder.className = 'tile-placeholder';

    const avatar = document.createElement('div');
    avatar.className = 'avatar-circle';
    avatar.textContent = initialLetter(label);

    placeholder.appendChild(avatar);

    const meta = document.createElement('div');
    meta.className = 'tile-meta';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'tile-meta-name';
    nameSpan.textContent = isLocal ? `${label} (вы)` : label;

    const mutedIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    mutedIcon.setAttribute('class', 'tile-muted-icon');
    mutedIcon.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-mic-off');
    mutedIcon.appendChild(use);

    meta.appendChild(nameSpan);
    meta.appendChild(mutedIcon);

    const hintSpan = document.createElement('span');
    hintSpan.className = 'tile-expand-hint';
    hintSpan.textContent = 'На весь экран';

    const handBadge = document.createElement('span');
    handBadge.className = 'tile-hand-badge';
    handBadge.hidden = true;
    const handSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    handSvg.setAttribute('class', 'icon');
    handSvg.setAttribute('aria-hidden', 'true');
    const handUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    handUse.setAttribute('href', '#i-hand');
    handSvg.appendChild(handUse);
    const handTxt = document.createElement('span');
    handTxt.textContent = 'Рука';
    handBadge.appendChild(handSvg);
    handBadge.appendChild(handTxt);

    tile.appendChild(video);
    tile.appendChild(placeholder);
    tile.appendChild(handBadge);
    tile.appendChild(hintSpan);
    tile.appendChild(meta);

    return tile;
  }

  function refreshTile(id) {
    const tile = document.getElementById(`tile-${id}`);
    if (!tile) return;

    const video = tile.querySelector('video');
    const placeholder = tile.querySelector('.tile-placeholder');
    const mutedIcon = tile.querySelector('.tile-muted-icon');

    if (id === 'local') {
      const activeStream = state.screenSharing && state.screenStream ? state.screenStream : state.localStream;
      if (video.srcObject !== activeStream) {
        video.srcObject = activeStream || null;
      }
      const showVideo = state.screenSharing || (state.camEnabled && state.hasVideoTrack);
      video.classList.toggle('is-screen', state.screenSharing);
      video.hidden = !showVideo;
      placeholder.hidden = showVideo;
      mutedIcon.style.display = state.micEnabled && state.hasAudioTrack ? 'none' : 'block';
      const handBadge = tile.querySelector('.tile-hand-badge');
      if (handBadge) handBadge.hidden = !state.handRaised;
      tile.classList.toggle('has-hand', Boolean(state.handRaised));
      return;
    }

    const peer = state.peers.get(id);
    if (!peer) return;
    // In LiveKit mode, remote audio plays through its own dedicated <audio> element in #audio-bin
    // so hiding/showing the <video> tile never silences a participant after Ctrl+F5 or camera-off.
    if (state.mode === 'livekit') {
      video.muted = true;
    }
    if (video.srcObject !== peer.stream) {
      video.srcObject = peer.stream;
    }
    const showVideo = peer.state.screen || peer.state.cam;
    video.classList.toggle('is-screen', Boolean(peer.state.screen));
    video.hidden = !showVideo;
    placeholder.hidden = showVideo;
    mutedIcon.style.display = peer.state.mic ? 'none' : 'block';
    const handBadge = tile.querySelector('.tile-hand-badge');
    if (handBadge) handBadge.hidden = !peer.state.hand;
    tile.classList.toggle('has-hand', Boolean(peer.state.hand));
    if (showVideo) {
      video.play().catch(() => {});
    }
  }

  function removePeer(peerId) {
    const peer = state.peers.get(peerId);
    if (!peer) return;
    disconnectAudioSourceForRecording(peerId);
    if (peer.audioEl) {
      try { peer.audioEl.srcObject = null; } catch { /* ignore */ }
      peer.audioEl.remove();
      peer.audioEl = null;
    }
    if (peer.pc) {
      try {
        peer.pc.close();
      } catch {
        // ignore
      }
    }
    state.peers.delete(peerId);
    const tile = document.getElementById(`tile-${peerId}`);
    if (tile) tile.remove();
    updateStageLayout();
    updateRecordingIndicator();
  }

  function ensurePeerConnection(peerInfo) {
    if (state.peers.has(peerInfo.id)) {
      return state.peers.get(peerInfo.id);
    }

    const pc = new RTCPeerConnection({ iceServers: state.iceServers });
    const remoteStream = new MediaStream();
    const isPolite = state.selfPeerId < peerInfo.id;

    const peer = {
      id: peerInfo.id,
      name: peerInfo.name || 'Гость',
      state: peerInfo.state || { mic: true, cam: true, screen: false },
      pc,
      stream: remoteStream,
      pendingIce: [],
      makingOffer: false,
      ignoreOffer: false,
      isPolite,
    };

    state.peers.set(peer.id, peer);

    // Add tile immediately
    const stage = $('video-stage');
    stage.appendChild(createTileElement(peer.id, peer.name, false));
    refreshTile(peer.id);
    updateStageLayout();

    // Add local tracks
    if (state.localStream) {
      for (const track of state.localStream.getAudioTracks()) {
        pc.addTrack(track, state.localStream);
      }
      if (state.screenSharing && state.screenStream) {
        for (const track of state.screenStream.getVideoTracks()) {
          pc.addTrack(track, state.screenStream);
        }
      } else {
        for (const track of state.localStream.getVideoTracks()) {
          pc.addTrack(track, state.localStream);
        }
      }
    }

    pc.ontrack = (event) => {
      const stream = event.streams && event.streams[0];
      if (stream) {
        peer.stream = stream;
      } else {
        peer.stream.addTrack(event.track);
      }
      connectAudioSourceForRecording(peer.id, peer.stream);
      refreshTile(peer.id);
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        sendWs({ type: 'signal', targetId: peer.id, data: { candidate } });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        sendWs({ type: 'signal', targetId: peer.id, data: { description: pc.localDescription } });
      } catch {
        // Ignore transient negotiation race
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        setBanner('Не удалось установить прямое видеосоединение с участником. Возможно, мешает жёсткий NAT/фаервол — чат продолжает работать.');
      } else if (pc.connectionState === 'connected') {
        setBanner('');
      }
    };

    return peer;
  }

  async function handleSignal(fromId, data) {
    const peer = state.peers.get(fromId);
    if (!peer || !data) return;
    const { pc } = peer;

    try {
      if (data.description) {
        const description = data.description;
        const offerCollision =
          description.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !peer.isPolite && offerCollision;
        if (peer.ignoreOffer) return;

        await pc.setRemoteDescription(description);

        while (peer.pendingIce.length > 0) {
          const candidate = peer.pendingIce.shift();
          await pc.addIceCandidate(candidate);
        }

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          sendWs({ type: 'signal', targetId: peer.id, data: { description: pc.localDescription } });
        }
      } else if (data.candidate) {
        try {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(data.candidate);
          } else {
            peer.pendingIce.push(data.candidate);
          }
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch {
      // Non-fatal signaling error
    }
  }

  function startTimer() {
    state.callStartedAt = Date.now();
    clearInterval(state.timerHandle);
    const el = $('call-timer');
    el.textContent = '00:00';
    state.timerHandle = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.callStartedAt) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      el.textContent = `${mins}:${secs}`;
    }, 1000);
  }

  function stopTimer() {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }

  function appendChatMessage(msg) {
    const empty = $('chat-empty');
    if (empty) empty.hidden = true;

    const container = $('chat-messages');
    const item = document.createElement('div');
    item.className = 'chat-msg';

    const head = document.createElement('div');
    head.className = 'chat-msg-head';

    const author = document.createElement('span');
    author.className = 'chat-msg-author';
    author.textContent = msg.peerId === state.selfPeerId ? `${msg.name} (вы)` : msg.name;

    const time = document.createElement('span');
    time.className = 'tabular';
    const d = new Date(msg.ts || Date.now());
    time.textContent = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

    const body = document.createElement('div');
    body.className = 'chat-msg-body';
    body.textContent = msg.text;

    head.appendChild(author);
    head.appendChild(time);
    item.appendChild(head);
    item.appendChild(body);
    container.appendChild(item);
    container.scrollTop = container.scrollHeight;

    if (!state.chatOpen) {
      state.unreadChat = true;
      $('chat-unread-dot').hidden = false;
    }

    if (msg.peerId && msg.peerId !== state.selfPeerId) {
      playUiSound('msg-received');
    }
  }

  function setChatOpen(open) {
    state.chatOpen = open;
    $('chat-drawer').hidden = !open;
    const btn = $('btn-call-chat');
    btn.classList.toggle('is-active', open);
    btn.setAttribute('aria-pressed', String(open));
    if (open) {
      state.unreadChat = false;
      $('chat-unread-dot').hidden = true;
      $('input-chat').focus();
    }
  }

  function syncLkPeerState(participant) {
    const id = participant.identity;
    let peer = state.peers.get(id);
    if (!peer) {
      peer = {
        id,
        name: participant.name || 'Гость',
        state: {
          mic: Boolean(participant.isMicrophoneEnabled),
          cam: Boolean(participant.isCameraEnabled),
          screen: Boolean(participant.isScreenShareEnabled),
          recording: false,
        },
        pc: null,
        stream: new MediaStream(),
        pendingIce: [],
        makingOffer: false,
        ignoreOffer: false,
        isPolite: false,
      };
      state.peers.set(id, peer);
      const stage = $('video-stage');
      stage.appendChild(createTileElement(id, peer.name, false));
      updateStageLayout();
    } else {
      peer.name = participant.name || peer.name;
      peer.state.mic = Boolean(participant.isMicrophoneEnabled);
      peer.state.cam = Boolean(participant.isCameraEnabled);
      peer.state.screen = Boolean(participant.isScreenShareEnabled);
    }
    refreshTile(id);
    updateRecordingIndicator();
    return peer;
  }

  function updateAudioPlaybackBanner() {
    const bar = $('call-audio-bar');
    if (!bar) return;
    const blocked = Boolean(state.mode === 'livekit' && state.lkRoom && !state.lkRoom.canPlaybackAudio);
    bar.hidden = !blocked;
  }

  function attachLkRemoteTrack(track, publication, participant) {
    const peer = syncLkPeerState(participant);
    if (!track || !track.mediaStreamTrack) return;
    if (track.kind === 'video') {
      peer.stream.getVideoTracks().forEach((t) => peer.stream.removeTrack(t));
      peer.stream.addTrack(track.mediaStreamTrack);
      peer.state.screen = publication.source === window.LivekitClient.Track.Source.ScreenShare;
      peer.state.cam = true;
    } else if (track.kind === 'audio') {
      peer.stream.getAudioTracks().forEach((t) => peer.stream.removeTrack(t));
      peer.stream.addTrack(track.mediaStreamTrack);
      // Dedicated <audio> element independent of <video> visibility / Ctrl+F5 autoplay quirks
      const bin = $('audio-bin');
      if (bin) {
        if (peer.audioEl) {
          try { peer.audioEl.srcObject = null; } catch { /* ignore */ }
          peer.audioEl.remove();
        }
        const audioEl = track.attach();
        audioEl.autoplay = true;
        audioEl.playsInline = true;
        audioEl.volume = 1;
        peer.audioEl = audioEl;
        bin.appendChild(audioEl);
        audioEl.play().catch(() => {
          updateAudioPlaybackBanner();
        });
      }
      connectAudioSourceForRecording(peer.id, peer.stream);
      peer.state.mic = !publication.isMuted;
    }
    refreshTile(peer.id);
  }

  function detachLkRemoteTrack(track, publication, participant) {
    const peer = state.peers.get(participant.identity);
    if (!peer || !track || !track.mediaStreamTrack) return;
    peer.stream.removeTrack(track.mediaStreamTrack);
    if (track.kind === 'video') {
      if (publication.source === window.LivekitClient.Track.Source.ScreenShare) {
        peer.state.screen = false;
      } else {
        peer.state.cam = false;
      }
    } else if (track.kind === 'audio') {
      if (peer.audioEl) {
        try { track.detach(peer.audioEl); } catch { /* ignore */ }
        peer.audioEl.remove();
        peer.audioEl = null;
      }
      disconnectAudioSourceForRecording(peer.id);
      peer.state.mic = false;
    }
    refreshTile(peer.id);
  }

  async function enterLivekitCall() {
    const LK = window.LivekitClient;
    let tokenData;
    try {
      const res = await fetch('/api/livekit/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: state.roomId, name: state.displayName }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Не удалось получить доступ к комнате');
      }
      tokenData = await res.json();
    } catch (err) {
      setBanner(err.message || 'Ошибка подключения к медиа-серверу.');
      return;
    }

    state.selfPeerId = tokenData.identity;
    const room = new LK.Room({
      adaptiveStream: true,
      dynacast: true,
    });
    state.lkRoom = room;

    room.on(LK.RoomEvent.ParticipantConnected, (p) => {
      syncLkPeerState(p);
      showToast(`${p.name || 'Участник'} подключился`);
    });

    room.on(LK.RoomEvent.ParticipantDisconnected, (p) => {
      removePeer(p.identity);
    });

    room.on(LK.RoomEvent.TrackSubscribed, (track, pub, p) => {
      attachLkRemoteTrack(track, pub, p);
    });

    room.on(LK.RoomEvent.TrackUnsubscribed, (track, pub, p) => {
      detachLkRemoteTrack(track, pub, p);
    });

    room.on(LK.RoomEvent.TrackMuted, (_pub, p) => {
      if (p.identity !== state.selfPeerId) syncLkPeerState(p);
    });

    room.on(LK.RoomEvent.TrackUnmuted, (_pub, p) => {
      if (p.identity !== state.selfPeerId) syncLkPeerState(p);
    });

    room.on(LK.RoomEvent.LocalTrackPublished, (pub) => {
      if (pub.source === LK.Track.Source.ScreenShare) {
        syncLkLocalScreenPreview();
      }
    });

    room.on(LK.RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source === LK.Track.Source.ScreenShare) {
        state.screenStream = null;
        state.screenSharing = false;
        updateMediaButtons();
        refreshTile('local');
        sendMediaState();
      }
    });

    room.on(LK.RoomEvent.DataReceived, (payload, participant) => {
      if (!participant || participant.identity === state.selfPeerId) return;
      let msg;
      try {
        msg = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      if (msg.type === 'chat' && msg.text) {
        appendChatMessage({
          peerId: participant.identity,
          name: participant.name || msg.name || 'Гость',
          text: String(msg.text).slice(0, 500),
          ts: msg.ts || Date.now(),
        });
      } else if (msg.type === 'transcript' && msg.text) {
        appendTranscriptEntry({
          peerId: participant.identity,
          name: participant.name || msg.name || 'Гость',
          text: String(msg.text).slice(0, 500),
          ts: msg.ts || Date.now(),
        });
      } else if (msg.type === 'state' && msg.state) {
        const peer = syncLkPeerState(participant);
        const wasHand = Boolean(peer.state.hand);
        peer.state.recording = Boolean(msg.state.recording);
        peer.state.hand = Boolean(msg.state.hand);
        if (!wasHand && peer.state.hand) {
          playUiSound('hand-raise');
          showToast(`${peer.name} поднял руку`);
        }
        refreshTile(peer.id);
        updateRecordingIndicator();
      }
    });

    room.on(LK.RoomEvent.Disconnected, () => {
      if (state.lkRoom === room) {
        setBanner('Соединение с комнатой прервано. Проверьте интернет и обновите страницу.');
      }
    });

    room.on(LK.RoomEvent.AudioPlaybackStatusChanged, () => {
      updateAudioPlaybackBanner();
    });

    try {
      await room.connect(tokenData.url, tokenData.token);
      await room.startAudio().catch(() => {});
      updateAudioPlaybackBanner();
    } catch {
      setBanner('Не удалось подключиться к серверу. Проверьте интернет и попробуйте снова.');
      return;
    }

    // Sync participants already in the room
    for (const p of room.remoteParticipants.values()) {
      syncLkPeerState(p);
      for (const pub of p.trackPublications.values()) {
        if (pub.isSubscribed && pub.track) {
          attachLkRemoteTrack(pub.track, pub, p);
        }
      }
    }

    // Publish local tracks
    if (state.localStream) {
      const audioTrack = state.localStream.getAudioTracks()[0];
      const videoTrack = state.localStream.getVideoTracks()[0];
      if (audioTrack) {
        try {
          await room.localParticipant.publishTrack(audioTrack, { name: 'mic', source: LK.Track.Source.Microphone });
          if (!state.micEnabled) await room.localParticipant.setMicrophoneEnabled(false);
        } catch {
          // ignore
        }
      }
      if (videoTrack) {
        try {
          await room.localParticipant.publishTrack(videoTrack, { name: 'cam', source: LK.Track.Source.Camera });
          if (!state.camEnabled) await room.localParticipant.setCameraEnabled(false);
        } catch {
          // ignore
        }
      }
    }
  }

  function enterCall() {
    const nameInput = $('input-display-name').value.trim();
    state.displayName = nameInput || 'Гость';
    if (nameInput) {
      localStorage.setItem('sozvon_name', nameInput);
    }

    $('call-room-code').textContent = state.roomId;
    setBanner('');
    const stage = $('video-stage');
    stage.innerHTML = '';
    stage.appendChild(createTileElement('local', state.displayName, true));
    refreshTile('local');
    updateStageLayout();

    // Reset chat & notes
    const chatMessages = $('chat-messages');
    chatMessages.querySelectorAll('.chat-msg').forEach((n) => n.remove());
    $('chat-empty').hidden = false;
    state.transcriptEntries = [];
    const notesList = $('notes-list');
    if (notesList) notesList.querySelectorAll('.chat-msg').forEach((n) => n.remove());
    const notesEmpty = $('notes-empty');
    if (notesEmpty) notesEmpty.hidden = false;
    const notesInterim = $('notes-interim');
    if (notesInterim) {
      notesInterim.hidden = true;
      notesInterim.textContent = '';
    }
    setDrawerTab('chat');
    setChatOpen(false);

    showView('call');
    startTimer();

    if (state.mode === 'livekit') {
      enterLivekitCall();
      return;
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${wsProtocol}//${window.location.host}/ws`);
    state.ws = ws;

    ws.addEventListener('open', () => {
      sendWs({
        type: 'join',
        roomId: state.roomId,
        name: state.displayName,
        state: {
          mic: state.micEnabled && state.hasAudioTrack,
          cam: state.camEnabled && state.hasVideoTrack,
          screen: false,
        },
      });
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'joined') {
        state.selfPeerId = msg.peerId;
        for (const peerInfo of msg.peers || []) {
          ensurePeerConnection(peerInfo);
        }
        return;
      }

      if (msg.type === 'peer-joined') {
        if (msg.peer && msg.peer.id !== state.selfPeerId) {
          ensurePeerConnection(msg.peer);
          showToast(`${msg.peer.name} подключился`);
        }
        return;
      }

      if (msg.type === 'peer-left') {
        removePeer(msg.peerId);
        return;
      }

      if (msg.type === 'peer-state') {
        const peer = state.peers.get(msg.peerId);
        if (peer && msg.state) {
          peer.state = msg.state;
          refreshTile(msg.peerId);
          updateRecordingIndicator();
        }
        return;
      }

      if (msg.type === 'signal') {
        handleSignal(msg.fromId, msg.data);
        return;
      }

      if (msg.type === 'chat') {
        appendChatMessage(msg);
        return;
      }

      if (msg.type === 'transcript' && msg.text) {
        appendTranscriptEntry(msg);
        return;
      }

      if (msg.type === 'error') {
        setBanner(msg.message || 'Ошибка подключения');
      }
    });

    ws.addEventListener('close', () => {
      if (state.ws === ws) {
        setBanner('Связь с сервером комнаты прервана. Обновите страницу, чтобы переподключиться.');
      }
    });
  }

  function leaveCall(returnToLobby = true) {
    stopSpeechNotes();
    state.handRaised = false;
    stopRecording();
    stopTimer();
    const lkRoom = state.lkRoom;
    state.lkRoom = null;
    if (lkRoom) {
      try {
        lkRoom.disconnect();
      } catch {
        // ignore
      }
    }
    const ws = state.ws;
    state.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'leave' }));
        }
        ws.close();
      } catch {
        // ignore
      }
    }

    for (const peerId of Array.from(state.peers.keys())) {
      removePeer(peerId);
    }
    state.selfPeerId = null;

    if (state.screenStream) {
      state.screenStream.getTracks().forEach((t) => t.stop());
      state.screenStream = null;
      state.screenSharing = false;
    }

    if (returnToLobby && state.roomId) {
      updateMediaButtons();
      openLobby(state.roomId);
    }
  }

  // Event bindings
  $('btn-create-room').addEventListener('click', async () => {
    const btn = $('btn-create-room');
    const errorEl = $('home-error');
    errorEl.hidden = true;
    btn.disabled = true;

    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      if (!res.ok) throw new Error('server');
      const data = await res.json();
      await openLobby(data.id);
    } catch {
      errorEl.textContent = 'Не удалось создать комнату. Проверьте соединение и попробуйте снова.';
      errorEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  $('form-join-code').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('home-error');
    const id = extractRoomId($('input-room-code').value);
    if (!id) {
      errorEl.textContent = 'Введите код вида abcd-efgh или вставьте ссылку на комнату.';
      errorEl.hidden = false;
      return;
    }
    errorEl.hidden = true;
    await openLobby(id);
  });

  $('input-display-name').addEventListener('input', (e) => {
    $('lobby-avatar').textContent = initialLetter(e.target.value || 'Г');
  });

  $('btn-lobby-home').addEventListener('click', goHome);
  $('btn-lobby-copy').addEventListener('click', () => state.roomId && copyRoomLink(state.roomId));
  $('btn-lobby-copy-link').addEventListener('click', () => state.roomId && copyRoomLink(state.roomId));
  $('btn-call-copy').addEventListener('click', () => state.roomId && copyRoomLink(state.roomId));

  $('btn-lobby-mic').addEventListener('click', toggleMic);
  $('btn-lobby-cam').addEventListener('click', toggleCam);
  $('btn-call-mic').addEventListener('click', toggleMic);
  $('btn-call-cam').addEventListener('click', toggleCam);
  $('btn-enable-audio')?.addEventListener('click', async () => {
    if (!state.lkRoom) return;
    try {
      await state.lkRoom.startAudio();
    } catch {
      // ignore
    }
    state.peers.forEach((peer) => {
      if (peer.audioEl) {
        peer.audioEl.play().catch(() => {});
      }
    });
    updateAudioPlaybackBanner();
  });

  $('btn-call-screen').addEventListener('click', toggleScreenShare);
  $('btn-screen-bar-stop')?.addEventListener('click', () => {
    if (state.screenSharing) toggleScreenShare();
  });
  $('btn-call-hand')?.addEventListener('click', toggleHand);
  $('btn-call-rec').addEventListener('click', toggleRecording);
  $('btn-rec-bar-stop')?.addEventListener('click', () => {
    if (state.isRecording) stopRecording();
  });
  $('btn-call-chat').addEventListener('click', () => setChatOpen(!state.chatOpen));
  $('btn-chat-close').addEventListener('click', () => setChatOpen(false));
  $('btn-call-leave').addEventListener('click', () => leaveCall(true));

  $('form-enter-call').addEventListener('submit', (e) => {
    e.preventDefault();
    enterCall();
  });

  $('form-chat').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('input-chat');
    const text = input.value.trim();
    if (!text) return;
    if (state.mode === 'livekit') {
      const msg = {
        type: 'chat',
        peerId: state.selfPeerId,
        name: state.displayName,
        text,
        ts: Date.now(),
      };
      appendChatMessage(msg);
      sendWs(msg);
    } else {
      sendWs({ type: 'chat', text });
    }
    playUiSound('msg-sent');
    input.value = '';
  });

  window.addEventListener('popstate', () => {
    const roomId = parseRoomFromUrl();
    if (roomId) {
      openLobby(roomId);
    } else {
      goHome();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.focusedTileId) {
      setFocusedTile(null);
    }
  });

  window.addEventListener('beforeunload', () => {
    leaveCall(false);
    stopLocalMedia();
  });

  // Personal permanent room link (stored in localStorage, zero registration)
  const PERSONAL_KEY = 'sozvon_personal_room';
  $('btn-personal-link')?.addEventListener('click', async () => {
    let id = localStorage.getItem(PERSONAL_KEY);
    if (!id || !ROOM_ID_RE.test(id)) {
      try {
        const res = await fetch('/api/rooms', { method: 'POST' });
        if (!res.ok) throw new Error('server');
        const data = await res.json();
        id = data.id;
        localStorage.setItem(PERSONAL_KEY, id);
      } catch {
        showToast('Не удалось создать постоянную ссылку. Попробуйте ещё раз.');
        return;
      }
    }
    const label = $('personal-link-label');
    if (label) label.textContent = `Моя ссылка: ${id}`;
    await copyRoomLink(id);
  });

  // Schedule meeting modal (.ics calendar invite generator)
  let scheduledRoom = null;

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toIcsUtc(date) {
    return (
      date.getUTCFullYear() +
      pad2(date.getUTCMonth() + 1) +
      pad2(date.getUTCDate()) +
      'T' +
      pad2(date.getUTCHours()) +
      pad2(date.getUTCMinutes()) +
      pad2(date.getUTCSeconds()) +
      'Z'
    );
  }

  function escapeIcs(text) {
    return String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function openScheduleModal() {
    const backdrop = $('schedule-backdrop');
    if (!backdrop) return;
    const now = new Date();
    now.setMinutes(0, 0, 0);
    now.setHours(now.getHours() + 1);
    const dateInput = $('sched-date');
    const timeInput = $('sched-time');
    if (dateInput && !dateInput.value) {
      dateInput.value = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    }
    if (timeInput && !timeInput.value) {
      timeInput.value = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    }
    backdrop.hidden = false;
  }

  function closeScheduleModal() {
    const backdrop = $('schedule-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  $('btn-open-schedule')?.addEventListener('click', openScheduleModal);
  $('btn-schedule-close')?.addEventListener('click', closeScheduleModal);
  $('schedule-backdrop')?.addEventListener('click', (e) => {
    if (e.target === $('schedule-backdrop')) closeScheduleModal();
  });

  $('form-schedule')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btn-sched-create');
    btn.disabled = true;
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      if (!res.ok) throw new Error('server');
      const data = await res.json();
      const title = $('sched-title').value.trim() || 'Созвон';
      const dateStr = $('sched-date').value;
      const timeStr = $('sched-time').value || '10:00';
      const durationMin = Number($('sched-duration').value || 60);
      const url = getRoomUrl(data.id);
      scheduledRoom = { id: data.id, url, title, dateStr, timeStr, durationMin };
      $('sched-link-text').textContent = url;
      $('schedule-result').hidden = false;
      btn.textContent = 'Создать другую ссылку';
      showToast('Ссылка создана');
    } catch {
      showToast('Не удалось создать встречу. Попробуйте снова.');
    } finally {
      btn.disabled = false;
    }
  });

  $('btn-sched-copy')?.addEventListener('click', () => {
    if (scheduledRoom) copyRoomLink(scheduledRoom.id);
  });

  $('btn-sched-ics')?.addEventListener('click', () => {
    if (!scheduledRoom) return;
    const { id, url, title, dateStr, timeStr, durationMin } = scheduledRoom;
    const start = dateStr ? new Date(`${dateStr}T${timeStr}:00`) : new Date(Date.now() + 3600000);
    const end = new Date(start.getTime() + durationMin * 60000);
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//sozvon.malinkin.pro//RU',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${id}@sozvon.malinkin.pro`,
      `DTSTAMP:${toIcsUtc(new Date())}`,
      `DTSTART:${toIcsUtc(start)}`,
      `DTEND:${toIcsUtc(end)}`,
      `SUMMARY:${escapeIcs(title)}`,
      `DESCRIPTION:${escapeIcs(`Подключиться к созвону: ${url}`)}`,
      `LOCATION:${escapeIcs(url)}`,
      `URL:${url}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = `sozvon-${id}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 10000);
    showToast('Приглашение (.ics) скачано');
  });

  // Drawer tabs (Чат | Конспект) & local browser SpeechRecognition notes
  function setDrawerTab(tab) {
    const isNotes = tab === 'notes';
    $('tab-chat')?.classList.toggle('is-active', !isNotes);
    $('tab-chat')?.setAttribute('aria-selected', String(!isNotes));
    $('tab-notes')?.classList.toggle('is-active', isNotes);
    $('tab-notes')?.setAttribute('aria-selected', String(isNotes));
    const pChat = $('panel-chat');
    const pNotes = $('panel-notes');
    if (pChat) pChat.hidden = isNotes;
    if (pNotes) pNotes.hidden = !isNotes;
  }

  function appendTranscriptEntry(entry) {
    if (!entry || !entry.text) return;
    state.transcriptEntries.push(entry);
    const empty = $('notes-empty');
    if (empty) empty.hidden = true;
    const list = $('notes-list');
    if (!list) return;

    const item = document.createElement('div');
    item.className = 'chat-msg';
    const head = document.createElement('div');
    head.className = 'chat-msg-head';
    const author = document.createElement('span');
    author.className = 'chat-msg-author';
    author.textContent = entry.peerId === state.selfPeerId ? `${entry.name} (вы)` : entry.name;
    const time = document.createElement('span');
    time.className = 'tabular';
    time.textContent = new Date(entry.ts || Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const body = document.createElement('div');
    body.className = 'chat-msg-body';
    body.textContent = entry.text;

    head.appendChild(author);
    head.appendChild(time);
    item.appendChild(head);
    item.appendChild(body);
    list.appendChild(item);
    list.scrollTop = list.scrollHeight;
  }

  function updateNotesUi() {
    const btn = $('btn-notes-toggle');
    const lbl = $('notes-toggle-label');
    const status = $('notes-status');
    if (btn) btn.classList.toggle('is-recording', state.notesActive);
    if (lbl) lbl.textContent = state.notesActive ? 'Остановить' : 'Включить субтитры';
    if (status) status.textContent = state.notesActive ? 'Слушаю речь…' : 'Локально в браузере';
  }

  function stopSpeechNotes() {
    state.notesActive = false;
    if (state.recognition) {
      const rec = state.recognition;
      state.recognition = null;
      try { rec.onend = null; rec.stop(); } catch { /* ignore */ }
    }
    const interimEl = $('notes-interim');
    if (interimEl) {
      interimEl.hidden = true;
      interimEl.textContent = '';
    }
    updateNotesUi();
  }

  function startSpeechNotes() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('Этот браузер не поддерживает субтитры — используйте Chrome или Яндекс Браузер.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'ru-RU';
    rec.continuous = true;
    rec.interimResults = true;
    state.recognition = rec;
    state.notesActive = true;
    updateNotesUi();

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const txt = res[0]?.transcript?.trim() || '';
        if (!txt) continue;
        if (res.isFinal) {
          const entry = {
            type: 'transcript',
            peerId: state.selfPeerId,
            name: state.displayName || 'Гость',
            text: txt,
            ts: Date.now(),
          };
          appendTranscriptEntry(entry);
          sendWs(entry);
        } else {
          interim += `${txt} `;
        }
      }
      const interimEl = $('notes-interim');
      if (interimEl) {
        if (interim.trim()) {
          interimEl.textContent = interim.trim();
          interimEl.hidden = false;
        } else {
          interimEl.hidden = true;
          interimEl.textContent = '';
        }
      }
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        showToast('Нет доступа к распознаванию речи в браузере.');
        stopSpeechNotes();
      }
    };

    rec.onend = () => {
      if (state.notesActive && state.recognition === rec) {
        try { rec.start(); } catch { stopSpeechNotes(); }
      }
    };

    try {
      rec.start();
      showToast('Субтитры включены (локально)');
    } catch {
      stopSpeechNotes();
    }
  }

  function buildTranscriptMarkdown() {
    const lines = [
      `# Конспект созвона (${state.roomId || 'комната'})`,
      `Дата: ${new Date().toLocaleString('ru-RU')}`,
      '',
    ];
    for (const e of state.transcriptEntries) {
      const t = new Date(e.ts || Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      lines.push(`**[${t}] ${e.name}:** ${e.text}`);
    }
    return lines.join('\n');
  }

  $('tab-chat')?.addEventListener('click', () => setDrawerTab('chat'));
  $('tab-notes')?.addEventListener('click', () => setDrawerTab('notes'));
  $('btn-notes-toggle')?.addEventListener('click', () => {
    if (state.notesActive) stopSpeechNotes();
    else startSpeechNotes();
  });

  $('btn-notes-ai-copy')?.addEventListener('click', async () => {
    if (state.transcriptEntries.length === 0) {
      showToast('Сначала включите субтитры, чтобы появился текст.');
      return;
    }
    const prompt = [
      'Сделай структурированный протокол встречи по расшифровке ниже:',
      '1. Краткое резюме (3–5 пунктов).',
      '2. Принятые решения.',
      '3. Список задач (кто / что / срок, если назван).',
      '4. Открытые вопросы.',
      '',
      '---',
      buildTranscriptMarkdown(),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(prompt);
      showToast('Скопировано с промптом для ИИ');
    } catch {
      window.prompt('Скопируйте текст с промптом:', prompt);
    }
  });

  $('btn-notes-download')?.addEventListener('click', () => {
    if (state.transcriptEntries.length === 0) {
      showToast('Сначала включите субтитры, чтобы появился текст.');
      return;
    }
    const md = buildTranscriptMarkdown();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sozvon-konspekt-${state.roomId || 'call'}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showToast('Конспект сохранён (.md)');
  });

  // Boot
  (async () => {
    const savedPersonal = localStorage.getItem(PERSONAL_KEY);
    if (savedPersonal && ROOM_ID_RE.test(savedPersonal)) {
      const label = $('personal-link-label');
      if (label) label.textContent = `Моя ссылка: ${savedPersonal}`;
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    let deferredPrompt = null;
    const installWrap = $('pwa-install-wrap');
    const installBtn = $('btn-pwa-install');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      if (installWrap) installWrap.hidden = false;
    });
    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        await deferredPrompt.userChoice.catch(() => {});
        deferredPrompt = null;
        if (installWrap) installWrap.hidden = true;
      });
    }
    window.addEventListener('appinstalled', () => {
      if (installWrap) installWrap.hidden = true;
      showToast('Созвон установлен на устройство');
    });

    await loadConfig();
    const roomId = parseRoomFromUrl();
    if (roomId) {
      await openLobby(roomId);
    } else {
      showView('home');
    }
  })();
})();
