'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';
import type { Member, SettlementPeriod } from '@/types';
import { buildWrapped } from '@/lib/wrapped';
import { drawPoster } from '@/lib/wrapped-poster';
import { formatVND } from '@/lib/settlement-algorithm';

type Props = {
  title: string;
  periods: SettlementPeriod[];
  previous?: SettlementPeriod[];
  members: Member[];
  onClose: () => void;
};

export function WrappedDialog({ title, periods, previous, members, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stats = useMemo(() => buildWrapped(periods, members, previous), [periods, members, previous]);
  const [image, setImage] = useState<{ url: string; file: File }>();
  const [error, setError] = useState('');

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      el.close();
    };
  }, []);

  useEffect(() => {
    if (!stats) return;
    let disposed = false;
    let url: string | undefined;
    async function render() {
      await document.fonts.ready;
      if (disposed || !canvas.current || !stats) return;
      drawPoster(canvas.current, title, stats);
      canvas.current.toBlob(blob => {
        if (disposed) return;
        if (!blob) return setError('Không thể lưu ảnh trên thiết bị này.');
        url = URL.createObjectURL(blob);
        setImage({ url, file: new File([blob], 'EquiPay-Wrapped.png', { type: 'image/png' }) });
      });
    }
    render().catch(() => { if (!disposed) setError('Không thể tạo ảnh. Vui lòng thử lại.'); });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [title, stats]);

  async function share() {
    if (!image) return;
    try {
      await navigator.share({ files: [image.file], title: 'EquiPay Wrapped' });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError('Hãy tải ảnh PNG để chia sẻ thủ công.');
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="wrapped-title" onCancel={onClose}
      className="m-auto max-h-[96dvh] w-[min(95vw,440px)] bg-slate-900 text-slate-100 p-4 rounded-3xl backdrop:bg-black/75">
      <div className="flex justify-between items-center mb-2">
        <h2 id="wrapped-title" className="font-bold text-lg">EquiPay Wrapped</h2>
        <button onClick={onClose} aria-label="Đóng Wrapped" className="size-11 grid place-items-center rounded-full hover:bg-slate-800"><X size={20} /></button>
      </div>
      {stats ? (
        <>
          <canvas ref={canvas} width={1080} height={1920} role="img"
            aria-label={[title, formatVND(stats.total), stats.count + ' khoản chi', stats.change,
              ...stats.awards.map(a => [a.title, a.name, a.detail].join(', '))].filter(Boolean).join('. ')}
            className="rounded-2xl mx-auto block w-full max-w-[40dvh] h-auto" />
          <p className="my-3 text-center text-xs text-slate-400">Ảnh có tên thành viên và số tiền chi tiêu.</p>
          {image && <div className="flex gap-2">
            <a download={image.file.name} href={image.url} className="primary-action rounded-xl flex-1 min-h-11 text-sm font-semibold flex gap-2 items-center justify-center"><Download size={16} /> Tải PNG</a>
            {navigator.canShare?.({ files: [image.file] }) &&
              <button onClick={share} className="rounded-xl bg-slate-800 flex-1 min-h-11 text-sm font-semibold flex gap-2 items-center justify-center"><Share2 size={16} /> Chia sẻ</button>}
          </div>}
          {error && <p role="alert" className="mt-2 text-sm text-rose-400">{error}</p>}
        </>
      ) : <p className="py-6 text-slate-400">Chưa có khoản chi để tổng kết. Nợ chuyển kỳ và các lần trả nợ không tính vào chi tiêu.</p>}
    </dialog>
  );
}
