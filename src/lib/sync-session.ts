import type { GroupState } from '@/types';
import { BACKUP, loadCopy, persistCopy, type LocalCopy } from './storage';
import { fetchCloudState, pushCloudState } from '@/lib/supabase';
import { equal, losesRecords, reconcile } from './reconcile';

export type SyncNotice = { message: string; conflict?: boolean };
const conflict: SyncNotice = {
  conflict: true,
  message: 'Sổ trên máy và sổ nhóm khác nhau. Đã tạm dừng ghi để tránh mất dữ liệu.',
};

// Single writer per tab. Realtime only requests a fresh read, never applies a
// potentially delayed payload. A newer edit during POST keeps its own pending flag.
export class SyncSession {
  private running?: Promise<void>;
  private requested = false;
  private stopped = false;
  private conflictVersion?: string;
  private storageFailed = false;
  constructor(
    private copy: LocalCopy,
    private display: (state: GroupState) => void,
    private notify: (notice: SyncNotice | null) => void,
    private prepare: (state: GroupState) => Promise<GroupState>,
  ) {}

  stop() { this.stopped = true; }

  private save(next: LocalCopy) {
    if (this.stopped) return false;
    try {
      if (loadCopy().token !== this.copy.token) {
        this.requested = true;
        return false;
      }
      this.copy = persistCopy(next);
      this.storageFailed = false;
      this.display(next.state);
      return true;
    } catch {
      this.storageFailed = true;
      this.notify({ message: 'Không ghi được bộ nhớ trình duyệt. Hãy sao lưu trước khi đóng trang.' });
      return false;
    }
  }

  edit(state: GroupState) {
    const current = this.copy;
    if (this.conflictVersion) {
      this.notify(conflict);
      return false;
    }
    const next = { ...current, state, pending: true, base: current.pending ? current.base : current.state };
    if (!this.save(next)) {
      if (!this.stopped) {
        this.notify({ message: this.storageFailed ? 'Không đủ bộ nhớ để lưu thay đổi. Hãy sao lưu và thử lại.' :
          'Tab khác đã cập nhật sổ. Thay đổi vừa rồi chưa lưu, vui lòng kiểm tra và thử lại.' });
        if (!this.storageFailed) void this.refresh();
      }
      return false;
    }
    void this.refresh();
    return true;
  }

  refresh() {
    this.requested = true;
    if (!this.running) {
      this.running = this.drain().catch(() => {
        this.notify({ message: 'Không thể đồng bộ. Hãy kiểm tra kết nối và thử lại.' });
      }).finally(() => {
        this.running = undefined;
        if (this.requested && !this.stopped) void this.refresh();
      });
    }
    return this.running;
  }

  private async drain() {
    let retries = 0;
    while (!this.stopped && this.requested) {
      this.requested = false;
      const stored = loadCopy();
      if (stored.token !== this.copy.token) {
        this.copy = stored;
        this.display(stored.state);
      }
      const start = this.copy;
      if (start.pending && !this.conflictVersion) {
        const result = await pushCloudState(start.state, start.version);
        if (this.stopped) return;
        if (result.success && result.updatedAt) {
          retries = 0;
          const newer = start !== this.copy;
          if (this.save({
            state: this.copy.state, version: result.updatedAt, pending: newer,
            base: newer ? start.state : undefined,
          })) {
            this.notify(result.warnings?.length ? { message: 'Sổ nhóm đã lưu nhưng bảng phụ chưa cập nhật: ' + result.warnings.join(', ') } : null);
          }
          continue;
        }
        if (!result.conflict) {
          this.notify({ message: 'Đã lưu trên máy, đang chờ đồng bộ. ' + (result.error || '') });
          continue;
        }
        if (++retries > 1) {
          this.notify({ message: 'Sổ đang được cập nhật liên tục. Đã giữ thay đổi trên máy, hãy thử lại.' });
          return;
        }
      }

      const cloud = await fetchCloudState();
      if (this.stopped || start !== this.copy) continue;
      if (cloud.error) {
        this.notify({ message: 'Chưa đồng bộ được sổ nhóm. ' + cloud.error });
        continue;
      }
      const remote = cloud.state;
      if (!remote) {
        if (start.version || start.pending) {
          this.notify({ message: 'Không tìm thấy sổ đã đồng bộ. Kiểm tra cấu hình Supabase trước khi tiếp tục.' });
          continue;
        }
        const state = await this.prepare(start.state);
        if (start === this.copy && this.save({ state, version: null, pending: true, base: start.state })) this.requested = true;
        continue;
      }
      const version = cloud.updatedAt;
      if (!version || (start.version && Date.parse(version) < Date.parse(start.version))) {
        this.notify({ message: 'Bản tải về cũ hơn bản trên máy. Đã giữ nguyên dữ liệu.' });
        continue;
      }
      if (!start.pending && start.version === version && !equal(start.state, remote)) {
        this.conflictVersion = version;
        this.notify(conflict);
        continue;
      }
      const merged = start.pending ? reconcile(start.base, start.state, remote)
        : losesRecords(start.state, remote) ? null : remote;
      if (!merged) {
        this.conflictVersion = version;
        this.notify(conflict);
        continue;
      }
      const state = await this.prepare(merged);
      if (start !== this.copy || this.stopped) continue;
      this.conflictVersion = undefined;
      const pending = !equal(state, remote);
      if (!pending && !start.pending && version === start.version && equal(state, start.state)) {
        this.notify(null);
        continue;
      }
      const incomingIds = new Set(remote.expenses.map(e => e.id));
      if (!start.pending && start.state.expenses.some(e => !incomingIds.has(e.id))) {
        localStorage.setItem(BACKUP, JSON.stringify(start.state));
      }
      if (!this.save({ state, version, pending, base: pending ? remote : undefined })) continue;
      this.notify(null);
      if (pending) this.requested = true;
    }
  }

  async useCloud() {
    if (!this.conflictVersion || this.stopped) return;
    await this.running;
    const start = this.copy;
    const cloud = await fetchCloudState();
    if (this.stopped || start !== this.copy || !cloud.state || cloud.updatedAt !== this.conflictVersion) {
      void this.refresh();
      return;
    }
    if (!confirm(`Dùng bản nhóm có ${cloud.state.expenses.length} khoản chi thay cho bản máy có ${start.state.expenses.length} khoản? Bản máy sẽ được lưu riêng trước khi thay thế.`)) return;
    try {
      localStorage.setItem(BACKUP, JSON.stringify(start.state));
      if (this.save({ state: cloud.state, version: cloud.updatedAt, pending: false })) {
        this.conflictVersion = undefined;
        this.notify(null);
      }
    } catch {
      this.notify({ ...conflict, message: 'Không đủ chỗ sao lưu. Đã giữ nguyên bản máy.' });
    }
  }
}
