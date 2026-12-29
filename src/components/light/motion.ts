import { createScene } from './scene.js';
import type { ModeId } from '@/lib/types';

export function mountLight(root: HTMLElement, input: HTMLTextAreaElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('#sky')!;
  const form = input.form!;
  const scene = createScene(canvas);
  if (!scene) return null;

  const sections = Array.from(root.querySelectorAll<HTMLElement>('[data-k]'));
  const follow = () => {
    const middle = window.scrollY + innerHeight / 2;
    let key = 0;
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i];
      const center = (el: HTMLElement) => el.offsetTop + Math.min(el.offsetHeight, innerHeight) / 2;
      if (middle < center(section)) break;
      const n = sections[i + 1];
      key = Number(section.dataset.k);
      if (n) {
        const step = Math.min(1, Math.max(0, 1 + (middle - center(n)) / (innerHeight * .8)));
        key += (Number(n.dataset.k) - key) * step;
      }
    }
    scene.to(key);
  };
  const listeners = new AbortController();
  const options = { signal: listeners.signal, passive: true };
  window.addEventListener('scroll', follow, options);
  window.addEventListener('resize', follow, options);
  follow();
  const lit = root.querySelectorAll<HTMLElement>('[data-lit]');
  scene.light((x: number, y: number, gain: number) => {
    for (const el of lit) {
      const r = el.getBoundingClientRect();
      if (r.bottom < -80 || r.top > innerHeight + 80) continue;
      el.style.setProperty('--x', (x - r.left).toFixed() + 'px');
      el.style.setProperty('--y', (y - r.top).toFixed() + 'px');
      el.style.setProperty('--g', gain.toFixed(3));
    }
  });
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!calm) {
    window.addEventListener('pointermove', e => {
      form.style.setProperty('--ry', ((e.clientX / innerWidth - .5) * 5).toFixed(2) + 'deg');
      form.style.setProperty('--rx', ((.5 - e.clientY / innerHeight) * 4).toFixed(2) + 'deg');
    }, options);
    const measure = document.createElement('canvas').getContext('2d')!;
    input.addEventListener('input', () => {
      const r = input.getBoundingClientRect();
      measure.font = getComputedStyle(input).font;
      const w = measure.measureText(input.value.slice(0, input.selectionStart).split('\n').pop() || '').width;
      scene.spark(r.left + w % r.width, r.top + 18 + Math.floor(w / r.width) * 30, 5);
    }, options);
  }

  let echo: HTMLElement | null = null;
  const timers: number[] = [];
  function clear() {
    timers.splice(0).forEach(id => clearTimeout(id));
    echo?.remove();
    echo = null;
    form.classList.remove('receiving');
  }

  // 真实草稿一直留在受控输入框内，失败时可原样重试。
  function receive(text: string) {
    if (calm || scrollY > innerHeight * .4 || document.hidden) return 0;
    clear();
    const box = document.createElement('div');
    echo = box;
    const mark = document.createElement('i');
    const css = getComputedStyle(input);
    box.className = 'heldText';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      top: input.offsetTop + 'px', left: input.offsetLeft + 'px', width: input.offsetWidth + 'px',
      height: input.offsetHeight + 'px', padding: css.padding, font: css.font, lineHeight: css.lineHeight,
    });
    box.append(text, mark);
    form.append(box);
    form.classList.add('receiving');
    box.scrollTop = box.scrollHeight;
    const caret = () => {
      const r = mark.getBoundingClientRect();
      return [r.right + 2, r.top + r.height / 2];
    };
    for (let i = 0; i < 9; i++) timers.push(window.setTimeout(() => {
      const [x, y] = caret();
      const width = Math.max(1, x - box.getBoundingClientRect().left);
      scene!.spark(x - width * i / 9, y, 22, width * .22);
      box.style.opacity = String(1 - i / 8);
    }, 780 + i * 50));
    scene!.receive(text, caret);
    return 2650;
  }
  // 侧栏出现、收起或窗口变宽窄时，重新量一次。
  const side = () => {
    const bar = root.querySelector<HTMLElement>('.projects');
    scene.dock(bar && getComputedStyle(bar).position === 'fixed' ? bar.offsetWidth : 0);
  };
  window.addEventListener('resize', side, options);
  side();
  return {
    receive, clear, side,
    tempo(mode: ModeId) { scene.tempo({ fast: 1.35, standard: 1, deep: .62 }[mode]); },
    destroy() { clear(); listeners.abort(); scene.destroy(); },
  };
}
