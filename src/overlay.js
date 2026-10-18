const pill = document.getElementById('pill');
const label = document.getElementById('label');
const bars = [...document.querySelectorAll('#bars span')];
const WEIGHTS = [0.5, 0.8, 1, 0.8, 0.5];

window.ditado.onOverlayState(({ state, message }) => {
  pill.className = 'pill';
  if (state === 'hidden') return;
  pill.classList.add('visible');
  if (state === 'opening') {
    pill.classList.add('busy');
    label.textContent = 'Abrindo microfone… espere';
  }
  if (state === 'listening') label.textContent = 'Ouvindo…';
  if (state === 'locked') {
    pill.classList.add('locked');
    label.textContent = message;
  }
  if (state === 'transcribing') {
    pill.classList.add('busy');
    label.textContent = 'Transcrevendo…';
  }
  if (state === 'info') {
    pill.classList.add('info');
    label.textContent = message;
  }
  if (state === 'error') {
    pill.classList.add('error');
    label.textContent = message;
  }
});

window.ditado.onOverlayLevel((level) => {
  bars.forEach((bar, i) => {
    bar.style.height = `${4 + level * 14 * WEIGHTS[i]}px`;
  });
});
