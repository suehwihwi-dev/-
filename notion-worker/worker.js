/**
 * 데일리 케어 → 노션 DB 중계 Worker (Cloudflare Workers 무료 플랜)
 *
 * 필요한 환경변수 (Worker > Settings > Variables and Secrets)
 *   NOTION_TOKEN      (Secret)  노션 내부 통합 토큰  ntn_... 또는 secret_...
 *   NOTION_DB_ID      (Text)    노션 데이터베이스 ID (32자리)
 *   SYNC_KEY          (Secret)  앱과 Worker만 아는 비밀번호 (아무 긴 문자열)
 *   ALLOWED_ORIGIN    (Text)    https://suehwihwi-dev.github.io
 *
 * 엔드포인트
 *   POST /setup  → DB에 필요한 열(속성)을 자동으로 만들어 줌 (처음 한 번)
 *   POST /sync   → { row: {...} } 하루치 기록을 날짜 기준으로 생성/업데이트
 */

const NOTION_VERSION = '2022-06-28';

// 노션 DB 열 정의: 이름 → 타입. 앱이 보내는 row의 키와 1:1로 맞춘다.
const SCHEMA = {
  날짜: 'title',          // "2026-11-25" (중복 방지용 키)
  일자: 'date',
  정신과약: 'checkbox',
  영양제: 'checkbox',
  복용시각: 'rich_text',
  복용메모: 'rich_text',
  취침: 'rich_text',
  기상: 'rich_text',
  수면시간: 'number',
  수면질: 'select',
  총칼로리: 'number',
  식사수: 'number',
  식단: 'rich_text',
  배변횟수: 'number',
  배변: 'rich_text',
  운동시간: 'number',
  운동: 'rich_text',
  스트레칭: 'multi_select',
  기분점수: 'number',
  기분: 'select',
  감정: 'multi_select',
  기분메모: 'rich_text',
  총평: 'rich_text',          // 하루 총평 (하루를 정리한 긴 코멘트)
  생리: 'checkbox',
  출혈량: 'select',
  분비물: 'select',
  생리증상: 'multi_select'
};

export default {
  async fetch(request, env) {
    const allowed = String(env.ALLOWED_ORIGIN || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] || '*'),
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405, cors);
    if (allowed.length && !allowed.includes(origin)) return json({ ok: false, error: 'origin not allowed' }, 403, cors);
    if (!env.SYNC_KEY || request.headers.get('X-Sync-Key') !== env.SYNC_KEY) {
      return json({ ok: false, error: 'bad sync key' }, 401, cors);
    }

    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    try {
      if (path === '/setup') {
        const added = await ensureSchema(env);
        return json({ ok: true, added }, 200, cors);
      }
      if (path === '/sync') {
        const body = await request.json();
        const row = body && body.row;
        if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.날짜 || '')) {
          return json({ ok: false, error: 'row.날짜 (YYYY-MM-DD) 필요' }, 400, cors);
        }
        row.일자 = row.날짜;
        // 빈 날(기록 초기화 등)은 기존 페이지만 비우고, 새 페이지는 만들지 않는다
        let schemaFixed = false;
        let result;
        try {
          result = await upsertRow(env, row, body.createIfMissing !== false);
        } catch (err) {
          // 앱이 새 열(예: 총평)을 보내는데 DB에 그 열이 없으면, 한 번 만들어 주고 다시 시도한다
          if (!isMissingPropertyError(err)) throw err;
          await ensureSchema(env);
          schemaFixed = true;
          result = await upsertRow(env, row, body.createIfMissing !== false);
        }
        return json({ ok: true, schemaFixed, ...result }, 200, cors);
      }
      return json({ ok: false, error: 'not found' }, 404, cors);
    } catch (err) {
      return json({ ok: false, error: String(err && err.message || err) }, 500, cors);
    }
  }
};

// ── 노션 API ──
async function notion(env, path, method, body, retry = 1) {
  const res = await fetch('https://api.notion.com/v1' + path, {
    method,
    headers: {
      'Authorization': 'Bearer ' + env.NOTION_TOKEN,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 429 && retry > 0) {
    const wait = Math.min(5, Number(res.headers.get('Retry-After')) || 1);
    await new Promise(r => setTimeout(r, wait * 1000));
    return notion(env, path, method, body, retry - 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Notion ${res.status}: ${data.message || res.statusText}`);
  return data;
}

// DB에 없는 열을 추가하고, 기본 제목 열(이름/Name)을 '날짜'로 바꾼다.
async function ensureSchema(env) {
  const db = await notion(env, '/databases/' + env.NOTION_DB_ID, 'GET');
  const existing = db.properties || {};
  const patch = {};
  const added = [];

  const titleKey = Object.keys(existing).find(k => existing[k].type === 'title');
  if (titleKey && titleKey !== '날짜') { patch[titleKey] = { name: '날짜' }; added.push('날짜(제목 이름 변경)'); }

  for (const [name, type] of Object.entries(SCHEMA)) {
    if (type === 'title' || existing[name]) continue;
    patch[name] = { [type]: {} };
    added.push(name);
  }
  if (Object.keys(patch).length) {
    await notion(env, '/databases/' + env.NOTION_DB_ID, 'PATCH', { properties: patch });
  }
  return added;
}

// 노션 DB에 없는 열 이름을 보내서 생긴 오류인지 (열을 만들고 다시 시도하기 위함)
function isMissingPropertyError(err) {
  const msg = String((err && err.message) || err);
  return /not a property|property .*does not exist|could not find property/i.test(msg);
}

async function upsertRow(env, row, createIfMissing) {
  const properties = toProperties(row);
  const found = await notion(env, `/databases/${env.NOTION_DB_ID}/query`, 'POST', {
    filter: { property: '날짜', title: { equals: row.날짜 } },
    page_size: 1
  });
  const page = found.results && found.results[0];
  if (page) {
    await notion(env, '/pages/' + page.id, 'PATCH', { properties });
    return { action: 'updated', id: page.id };
  }
  if (!createIfMissing) return { action: 'skipped' };
  const created = await notion(env, '/pages', 'POST', {
    parent: { database_id: env.NOTION_DB_ID },
    properties
  });
  return { action: 'created', id: created.id };
}

// ── 앱 row → 노션 속성 값 ──
function toProperties(row) {
  const props = {};
  for (const [name, type] of Object.entries(SCHEMA)) {
    if (!(name in row)) continue;
    const v = row[name];
    switch (type) {
      case 'title': props[name] = { title: textArr(v) }; break;
      case 'rich_text': props[name] = { rich_text: textArr(v) }; break;
      case 'date': props[name] = { date: v ? { start: v } : null }; break;
      case 'checkbox': props[name] = { checkbox: !!v }; break;
      case 'number': {
        const n = (v === null || v === '' || v === undefined) ? NaN : Number(v);
        props[name] = { number: Number.isFinite(n) ? n : null };
        break;
      }
      case 'select': props[name] = { select: v ? { name: optionName(v) } : null }; break;
      case 'multi_select': {
        const names = [...new Set((Array.isArray(v) ? v : []).filter(Boolean).map(optionName))];
        props[name] = { multi_select: names.map(n => ({ name: n })) };
        break;
      }
    }
  }
  return props;
}

// 노션 텍스트 블록은 조각당 2000자 제한 → 나눠서 넣는다 (최대 10조각)
function textArr(v) {
  const s = v === null || v === undefined ? '' : String(v);
  const out = [];
  for (let i = 0; i < s.length && out.length < 10; i += 1900) {
    out.push({ type: 'text', text: { content: s.slice(i, i + 1900) } });
  }
  return out;
}

// 노션 선택 옵션 이름에는 쉼표를 쓸 수 없고 100자 제한
function optionName(v) {
  return String(v).replace(/,/g, ' ').trim().slice(0, 100) || '-';
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }
  });
}
