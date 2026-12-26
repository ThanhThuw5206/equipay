import type { WrappedStats } from './wrapped';
import { formatVND } from './settlement-algorithm';

// Draw at 2x so preview and exported story share exactly the same typography.
export function drawPoster(canvas: HTMLCanvasElement, title: string, stats: WrappedStats) {
  const c = canvas.getContext('2d');
  if (!c) throw new Error('Canvas unavailable');
  c.setTransform(2, 0, 0, 2, 0, 0);
  const mint = '#71f9c6';
  const gold = '#ffdc71';
  const violet = '#c7b6ff';
  const bg = c.createLinearGradient(0, 0, 360, 960);
  bg.addColorStop(0, '#123f44');
  bg.addColorStop(0.46, '#10223b');
  bg.addColorStop(1, '#0c1427');
  c.fillStyle = bg;
  c.fillRect(0, 0, 540, 960);

  function line(value: string, x: number, y: number, size: number, color: string, width: number, weight = 600) {
    const ctx = c!;
    const font = (n: number) => `${weight} ${n}px "IBM Plex Sans Variable", sans-serif`;
    ctx.font = font(size);
    if (ctx.measureText(value).width > width) {
      ctx.font = font(Math.max(16, Math.floor(size * width / ctx.measureText(value).width)));
    }
    const chars = Array.from(value);
    if (ctx.measureText(value).width > width) {
      chars.length = Math.min(90, chars.length);
      while (chars.length && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
      value = chars.join('') + '…';
    }
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  c.strokeStyle = '#71f9c630';
  for (let r = 88; r < 390; r += 13) {
    c.beginPath();
    c.ellipse(480, 22, r, r * 0.72, -0.6, 0, Math.PI * 2);
    c.stroke();
  }
  c.save();
  c.translate(425, 107);
  c.rotate(0.17);
  c.lineWidth = 8;
  c.lineCap = 'round';
  c.strokeStyle = gold;
  c.stroke(new Path2D('M-30 -29 H-53 Q-53 9 -24 9 M30 -29 H53 Q53 9 24 9 M0 9 V41 M-21 43 H21'));
  c.fillStyle = gold;
  c.fill(new Path2D('M-35 -40 H35 C35 42 -35 42 -35 -40'));
  c.fillStyle = '#ae6414';
  c.fill(new Path2D('M0 -29 Q2 -15 14 -14 Q2 -12 0 1 Q-2 -12 -14 -14 Q-2 -15 0 -29'));
  c.restore();
  line('EquiPay', 38, 64, 28, mint, 300, 700);
  line('Wrapped', 34, 146, 72, '#ffffff', 330, 700);
  line(title, 38, 193, 24, '#d4e9ee', 460);
  line('TỔNG CHI CỦA NHÓM', 38, 263, 17, mint, 450);
  line(formatVND(stats.total), 34, 331, 61, '#ffffff', 466, 700);
  line(`${stats.count} khoản chi   /   ${stats.periods} kỳ đã chốt`, 38, 375, 22, '#d4e9ee', 460);
  if (stats.change) line(stats.change, 38, 410, 20, gold, 460);

  stats.awards.forEach((award, i) => {
    const y = (stats.change ? 446 : 426) + i * 148;
    const color = [gold, mint, violet][i];
    c.beginPath();
    c.roundRect(28, y, 484, 132, 23);
    c.fillStyle = '#ffffff0d';
    c.fill();
    c.strokeStyle = '#ffffff22';
    c.stroke();
    line('0' + (i + 1), 49, y + 39, 20, color, 38, 700);
    line(award.title.toUpperCase(), 96, y + 38, 17, color, 390);
    line(award.name, 49, y + 78, 31, '#ffffff', 440, 700);
    line(award.detail, 49, y + 109, 19, '#d4e9ee', 440, 500);
  });
  line('E Q U I P A Y    /    W R A P P E D', 38, 924, 15, mint, 440);
}
