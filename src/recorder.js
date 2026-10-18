// Janela oculta que grava o microfone em WebM/Opus e devolve o áudio ao processo main.
//
// Abrir o microfone pode levar de meio segundo a mais de um segundo (microfones de notebook
// com processamento próprio, fones Bluetooth trocando de modo). Por isso:
// - o main só mostra "Ouvindo…" depois que chega o primeiro áudio de verdade ('ready');
// - o microfone pode ficar aberto ("pronto") por um tempo depois de cada ditado, ou sempre,
//   para o próximo ditado começar na hora.

const AUDIO_CONSTRAINTS = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const FIRST_SIGNAL_TIMEOUT_MS = 2000;

let mic = null; // { stream, deviceId, ctx, analyser, data, hasSignal }
let opening = null; // promessa enquanto o microfone abre
let recorder = null;
let chunks = [];
let startedAt = 0;
let cancelled = false;
let levelTimer = null;
let peakLevel = 0;
let keepWarmMs = 0; // 0 = fecha ao terminar; Infinity = sempre aberto
let warmTimer = null;

function micIsUsable(deviceId) {
  return mic && mic.deviceId === deviceId && mic.stream.getAudioTracks().every((t) => t.readyState === 'live');
}

async function openMic(deviceId) {
  if (micIsUsable(deviceId)) return mic;
  if (opening) return opening;
  opening = (async () => {
    closeMic();
    let stream;
    try {
      const device = deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : {};
      stream = await navigator.mediaDevices.getUserMedia({ audio: { ...AUDIO_CONSTRAINTS, ...device } });
    } catch (err) {
      // O microfone escolhido pode ter sido desconectado: usa o padrão do Windows.
      if (err.name !== 'OverconstrainedError' && err.name !== 'NotFoundError') throw err;
      stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
    }
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    mic = { stream, deviceId, ctx, analyser, data: new Float32Array(analyser.fftSize), hasSignal: false };
    return mic;
  })();
  try {
    return await opening;
  } finally {
    opening = null;
  }
}

function closeMic() {
  clearTimeout(warmTimer);
  if (!mic) return;
  mic.ctx.close();
  mic.stream.getTracks().forEach((t) => t.stop());
  mic = null;
}

// Nível atual (0..1) e se já chegou áudio de verdade (enquanto acorda, o microfone entrega zeros).
function readLevel() {
  mic.analyser.getFloatTimeDomainData(mic.data);
  let sum = 0;
  let peak = 0;
  for (const v of mic.data) {
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  if (peak > 1e-6) mic.hasSignal = true;
  return Math.min(1, Math.sqrt(sum / mic.data.length) * 6);
}

async function waitForSignal() {
  const until = performance.now() + FIRST_SIGNAL_TIMEOUT_MS;
  while (!mic.hasSignal && performance.now() < until && !cancelled) {
    readLevel();
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function start(deviceId) {
  clearTimeout(warmTimer);
  cancelled = false;
  chunks = [];
  peakLevel = 0;
  const t0 = performance.now();
  const wasWarm = micIsUsable(deviceId);
  try {
    await openMic(deviceId);
  } catch (err) {
    window.ditado.sendRecorderError(`Microfone indisponível: ${err.message}`);
    return;
  }
  if (cancelled) {
    // Soltou o atalho antes do microfone abrir: avisa o main que não há áudio.
    window.ditado.sendAudio(null, 0, 0);
    scheduleRelease();
    return;
  }

  // Grava desde já; o aviso "Ouvindo…" só aparece quando chega o primeiro áudio.
  recorder = new MediaRecorder(mic.stream, { mimeType: 'audio/webm;codecs=opus' });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    const durationMs = Date.now() - startedAt;
    clearInterval(levelTimer);
    recorder = null;
    scheduleRelease();
    if (cancelled) return;
    const blob = new Blob(chunks, { type: 'audio/webm' });
    window.ditado.sendAudio(await blob.arrayBuffer(), durationMs, peakLevel);
  };
  startedAt = Date.now();
  recorder.start();

  await waitForSignal();
  if (cancelled || !recorder) return;
  window.ditado.sendReady({ readyMs: Math.round(performance.now() - t0), warm: wasWarm, signal: mic.hasSignal });
  levelTimer = setInterval(() => {
    if (!mic) return;
    const level = readLevel();
    peakLevel = Math.max(peakLevel, level);
    window.ditado.sendLevel(level);
  }, 60);
}

function stop() {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  else cancelled = true; // o microfone ainda estava abrindo
}

// Depois de um ditado: fecha o microfone na hora, depois de um tempo, ou nunca.
function scheduleRelease() {
  clearTimeout(warmTimer);
  if (keepWarmMs === Infinity) return;
  if (keepWarmMs > 0) warmTimer = setTimeout(() => !recorder && closeMic(), keepWarmMs);
  else closeMic();
}

// Modo "sempre pronto": abre já; nos outros modos, fecha se não estiver gravando.
async function setWarmMode({ mode, deviceId }) {
  keepWarmMs = mode === 'always' ? Infinity : mode === 'recent' ? 2 * 60 * 1000 : 0;
  if (recorder) return;
  if (mode === 'always') {
    try {
      await openMic(deviceId);
      await waitForSignal();
    } catch (err) {
      window.ditado.sendRecorderError(`Microfone indisponível: ${err.message}`);
    }
  } else if (mode === 'off' || (mic && mic.deviceId !== deviceId)) {
    closeMic();
  }
}

window.ditado.onRecorderCommand(({ cmd, deviceId, mode }) => {
  if (cmd === 'start') start(deviceId);
  else if (cmd === 'stop') stop();
  else if (cmd === 'cancel') {
    cancelled = true;
    stop();
  } else if (cmd === 'warm') setWarmMode({ mode, deviceId });
});
