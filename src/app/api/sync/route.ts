import { NextRequest, NextResponse } from 'next/server';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { GroupState } from '@/types';

function getSupabaseClientFromReq(req?: NextRequest): { client: SupabaseClient | null; source: string } {
  let url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    process.env.SUPABASE_REST_URL ||
    '';

  let key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_KEY ||
    '';

  let source = 'vercel_environment';

  // Nếu Vercel chưa có biến, nhận từ Client Header gửi lên
  if ((!url || !key) && req) {
    const headerUrl = req.headers.get('x-supabase-url');
    const headerKey = req.headers.get('x-supabase-key');
    if (headerUrl && headerKey) {
      url = headerUrl.trim();
      key = headerKey.trim();
      source = 'client_headers';
    }
  }

  url = url.trim().replace(/\/+$/, '').replace(/\/rest\/v1\/?$/, '');
  key = key.trim();

  if (!url || !key) {
    return { client: null, source: 'none' };
  }

  try {
    const client = createClient(url, key, {
      auth: { persistSession: false },
    });
    return { client, source };
  } catch (err) {
    console.error('Supabase client init error:', err);
    return { client: null, source: 'error' };
  }
}

/**
 * GET /api/sync : Tải dữ liệu toàn bộ nhóm
 */
export async function GET(req: NextRequest) {
  const { client: supabase, source } = getSupabaseClientFromReq(req);

  if (!supabase) {
    return NextResponse.json(
      {
        success: false,
        error: 'Chưa cấu hình Supabase URL hoặc Anon Key trên Vercel / Client.',
        envDetected: {
          has_NEXT_PUBLIC_SUPABASE_URL: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
          has_SUPABASE_URL: Boolean(process.env.SUPABASE_URL),
          has_POSTGRES_URL: Boolean(process.env.POSTGRES_URL),
          has_SUPABASE_ANON_KEY: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY),
        },
      },
      { status: 200 }
    );
  }

  try {
    const { data, error } = await supabase
      .from('equipay_group_data')
      .select('state_data, updated_at')
      .eq('id', 'default_group')
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          hint: 'Vui lòng chạy lại file supabase_schema.sql trong Supabase SQL Editor!',
          source,
        },
        { status: 200 }
      );
    }

    if (data && data.state_data) {
      return NextResponse.json({
        success: true,
        state: data.state_data as GroupState,
        updatedAt: data.updated_at,
        source,
      });
    }

    return NextResponse.json({
      success: true,
      state: null,
      message: 'Bảng equipay_group_data đã sẵn sàng nhưng chưa có bản ghi.',
      source,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err), source },
      { status: 500 }
    );
  }
}

/**
 * POST /api/sync : Lưu toàn bộ dữ liệu vào tất cả các bảng (equipay_group_data, members, user_accounts, expenses)
 */
export async function POST(req: NextRequest) {
  const { client: supabase, source } = getSupabaseClientFromReq(req);

  if (!supabase) {
    return NextResponse.json(
      {
        success: false,
        error: 'Chưa cấu hình Supabase URL hoặc Anon Key trên Vercel / Client.',
      },
      { status: 200 }
    );
  }

  try {
    const body = await req.json();
    const state: GroupState = body.state;
    const expected = body.expectedUpdatedAt;
    // A null version means create-only. Older clients must reload before writing.
    if (expected !== null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
      return NextResponse.json({ success: false, error: 'Hãy tải lại EquiPay trước khi đồng bộ.' }, { status: 428 });
    }

    if (!Array.isArray(state?.members) || state.members.length < 4 ||
        !Array.isArray(state.expenses) || !Array.isArray(state.history) || !Array.isArray(state.users)) {
      return NextResponse.json(
        { success: false, error: 'Thiếu dữ liệu state trong request' },
        { status: 400 }
      );
    }

    // Compare and write in ONE statement. Never upsert over a newer snapshot.
    const timestamp = Math.max(Date.now(), expected ? Date.parse(expected) + 1 : 0);
    const row = { state_data: state, updated_at: new Date(timestamp).toISOString() };
    const table = supabase.from('equipay_group_data');
    const mutation = expected === null
      ? table.insert({ id: 'default_group', ...row })
      : table.update(row).eq('id', 'default_group').eq('updated_at', expected);
    const { data, error: masterErr } = await mutation.select('updated_at').maybeSingle();
    if (masterErr?.code === '23505' || (!masterErr && !data)) {
      return NextResponse.json({ success: false, error: 'Sổ nhóm đã thay đổi.' }, { status: 409 });
    }
    if (masterErr || !data?.updated_at) {
      return NextResponse.json({ success: false, error: masterErr?.message || 'Không xác định được phiên bản.' }, { status: 500 });
    }
    const warnings: string[] = [];

    // 2. Lưu Bảng Members (Tên, Ngân hàng, STK của 4 thành viên)
    if (state.members && state.members.length > 0) {
      const memberRows = state.members.map((m) => ({
        id: m.id,
        name: m.name,
        avatar: m.avatar || '👤',
        color: m.color || '#3B82F6',
        bank_bin: m.bankBin || '',
        bank_name: m.bankName || '',
        account_number: m.accountNumber || '',
        account_name: m.accountName || '',
        is_admin: m.isAdmin || false,
      }));
      const { error } = await supabase.from('members').upsert(memberRows);
      if (error) warnings.push('members');
    }

    // 3. Lưu Bảng User Accounts (Tài khoản đăng nhập)
    if (state.users && state.users.length > 0) {
      const userRows = state.users.map((u) => ({
        id: u.id,
        username: u.username,
        password: u.password,
        display_name: u.displayName || u.username,
        role: u.role || 'MEMBER',
        member_id: u.memberId,
      }));
      const { error } = await supabase.from('user_accounts').upsert(userRows);
      if (error) warnings.push('user_accounts');
    }

    // 4. Lưu Bảng Expenses (Các khoản chi tiêu)
    if (state.expenses && state.expenses.length > 0) {
      const expenseRows = state.expenses.map((e) => ({
        id: e.id,
        title: e.title,
        amount: e.amount,
        payer_id: e.payerId,
        beneficiary_ids: e.beneficiaryIds || [],
        category: e.category || 'FOOD',
        date: e.date || new Date().toISOString(),
        note: e.note || null,
      }));
      const { error } = await supabase.from('expenses').upsert(expenseRows);
      if (error) warnings.push('expenses');
    }

    return NextResponse.json({
      success: true,
      updatedAt: data.updated_at,
      warnings,
      source,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err), source },
      { status: 500 }
    );
  }
}
