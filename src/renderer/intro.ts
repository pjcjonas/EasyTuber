/* Intro video: plays full-window when the editor opens, once per launch.
   Never in the stage window (?stage=1), which OBS captures. Click or any key skips it. */

export function initIntro(): void {
  const box = document.getElementById('intro');
  const video = document.getElementById('introVideo') as HTMLVideoElement | null;
  if (!box || !video) return;

  let seen = false;
  try {
    seen = sessionStorage.getItem('easytuber.introSeen') === '1';
  } catch {
    /* storage blocked */
  }
  if (new URLSearchParams(location.search).has('stage') || seen) {
    box.remove();
    return;
  }
  try {
    sessionStorage.setItem('easytuber.introSeen', '1');
  } catch {
    /* storage blocked */
  }

  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    window.removeEventListener('keydown', onKey, true);
    video.pause();
    box.classList.add('out');
    setTimeout(() => box.remove(), 600);
  };

  const onKey = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    finish();
  };

  box.hidden = false;
  box.addEventListener('click', finish);
  window.addEventListener('keydown', onKey, true);
  video.addEventListener('ended', finish);
  video.addEventListener('error', finish);
  setTimeout(finish, 20000);

  video.play().catch(() => {
    video.muted = true;
    video.play().catch(finish);
  });
}
