import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { GroupState } from '@/types';

const SUPABASE_CONFIG_KEY = 'EQUIPAY_SUPABASE_CONFIG_V1';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export function getSupabaseConfig(): SupabaseConfig {
  if (typeof window !== 'undefined') {
    try {
      // 1. Kiểm tra query parameters từ URL (Magic Link: ?supa_url=...&supa_key=...)
      const urlParams = new URLSearchParams(window.location.search);
      const queryUrl = urlParams.get('supa_url');
      const queryKey = urlParams.get('supa_key');

      if (queryUrl && queryKey) {
        const magicConfig = { url: queryUrl.trim(), anonKey: queryKey.trim() };
        localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify(magicConfig));
        window.history.replaceState({}, document.title, window.location.pathname);
        return magicConfig;
      }

      // 2. Kiểm tra localStorage đã lưu
      const stored = localStorage.getItem(SUPABASE_CONFIG_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.url && parsed.anonKey) {
          return parsed;
        }
      }
    } catch {
      // Ignore
    }
  }

  // 3. Sử dụng Environment Variables từ Vercel
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  };
}

export function saveSupabaseConfig(config: SupabaseConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify(config));
    cachedClient = null; // reset client cache
  } catch {
    // Ignore
  }
}

let cachedClient: SupabaseClient | null = null;
let lastUrl = '';
let lastKey = '';

export function getSupabaseClient(): SupabaseClient | null {
  const config = getSupabaseConfig();
  const url = (config.url || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1\/?$/, '');
  const anonKey = (config.anonKey || '').trim();

  if (!url || !anonKey) return null;

  if (cachedClient && lastUrl === url && lastKey === anonKey) {
    return cachedClient;
  }

  try {
    cachedClient = createClient(url, anonKey, {
      auth: { persistSession: false },
    });
    lastUrl = url;
    lastKey = anonKey;
    return cachedClient;
  } catch (err) {
    console.error('Failed to init Supabase client:', err);
    return null;
  }
}

// Use the same route for reads and writes. A failed request is ambiguous:
// the server may already have committed it. Never retry via an unguarded SDK write.
function headers(): Record<string, string> {
  const config = getSupabaseConfig();
  return config.url && config.anonKey
    ? { 'x-supabase-url': config.url, 'x-supabase-key': config.anonKey }
    : {};
}

export type CloudSnapshot = { state: GroupState | null; updatedAt: string | null; error?: string };

export async function fetchCloudState(): Promise<CloudSnapshot> {
  try {
    const res = await fetch('/api/sync', { headers: headers(), cache: 'no-store' });
    const json = await res.json();
    if (!res.ok || !json.success) throw new Error(json.error || 'Không tải được sổ nhóm.');
    if (json.state === null) return { state: null, updatedAt: null };
    if (!Number.isFinite(Date.parse(json.updatedAt)) || !Array.isArray(json.state?.members) ||
        json.state.members.length < 4 || !Array.isArray(json.state.expenses) || !Array.isArray(json.state.history)) {
      throw new Error('Dữ liệu nhóm hoặc phiên bản không hợp lệ.');
    }
    return { state: json.state, updatedAt: json.updatedAt };
  } catch (err) {
    return { state: null, updatedAt: null, error: err instanceof Error ? err.message : String(err) };
  }
}

type PushResult = { success: boolean; updatedAt?: string; conflict?: boolean; error?: string; warnings?: string[]; source?: string };
let pushQueue: Promise<PushResult> = Promise.resolve({ success: true });

export function pushCloudState(state: GroupState, expectedUpdatedAt: string | null): Promise<PushResult> {
  const requestHeaders = headers();
  const push = async (): Promise<PushResult> => {
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { ...requestHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, expectedUpdatedAt }),
      });
      if (res.status === 409) return { success: false, conflict: true };
      if (!res.ok) return { success: false, error: `Lỗi đồng bộ HTTP ${res.status}` };
      const json = await res.json();
      if (!json.success || !Number.isFinite(Date.parse(json.updatedAt))) {
        return { success: false, error: json.error || 'Chưa xác nhận phiên bản đã lưu.' };
      }
      return { success: true, updatedAt: json.updatedAt, warnings: json.warnings, source: 'server_api' };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  pushQueue = pushQueue.then(push, push);
  return pushQueue;
}

/**
 * Lắng nghe thay đổi Realtime từ Supabase khi có thành viên khác vừa thêm chi tiêu
 */
export function subscribeToCloudChanges(
  onUpdate: () => void
): (() => void) | null {
  const client = getSupabaseClient();
  if (!client) return null;

  try {
    const channel = client
      .channel('equipay_realtime_channel')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'equipay_group_data',
          filter: 'id=eq.default_group',
        },
        (payload) => {
          if (payload.new && 'state_data' in payload.new && payload.new.state_data) {
            onUpdate();
          }
        }
      )
      .subscribe();

    return () => {
      client.removeChannel(channel);
    };
  } catch (err) {
    console.warn('Realtime subscription error:', err);
    return null;
  }
}
