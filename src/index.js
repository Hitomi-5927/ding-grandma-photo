function getRoleFromHeader(request, env) {
  const passcode = (request.headers.get('X-Passcode') || '').trim();
  return matchPasscode(passcode, env);
}

function matchPasscode(passcode, env) {
  const p = (passcode || '').trim();
  if (!p) return null;
  if (env.ADMIN_PASSCODE && p === String(env.ADMIN_PASSCODE).trim()) return 'admin';
  if (env.FAMILY_PASSCODE && p === String(env.FAMILY_PASSCODE).trim()) return 'family';
  return null;
}

function extractYearNum(str) {
  const m = (str || '').match(/(19|20)\d{2}/);
  return m ? parseInt(m[0], 10) : null;
}

function getExt(filename, mimeType) {
  const m = (filename || '').match(/\.([a-zA-Z0-9]+)$/);
  if (m) return m[1].toLowerCase();
  if (mimeType && mimeType.includes('png')) return 'png';
  if (mimeType && mimeType.includes('webp')) return 'webp';
  return 'jpg';
}

function formatMemoryRow(row, comments, baseUrl) {
  const cleanBase = (baseUrl || '').replace(/\/+$/, '');
  return {
    id: row.id,
    author: row.author,
    year: row.year_label || '',
    yearNum: row.year_num === null || row.year_num === undefined ? null : Number(row.year_num),
    story: row.story || '',
    displayKey: row.display_key || '',
    originalKey: row.original_key || '',
    displayUrl: row.display_key && cleanBase ? `${cleanBase}/${row.display_key}` : '',
    originalUrl: row.original_key && cleanBase ? `${cleanBase}/${row.original_key}` : '',
    createdAt: row.created_at,
    comments: comments || []
  };
}

async function handleAuth(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return Response.json({ error: '请求格式错误' }, { status: 400 });
  }
  const passcode = String(body?.passcode || '').trim();
  const role = matchPasscode(passcode, env);
  if (!role) {
    return Response.json({ error: '口令不太对，请再核对一下哦' }, { status: 401 });
  }
  return Response.json({ role });
}

async function handleGetMemories(request, env) {
  if (!getRoleFromHeader(request, env)) {
    return Response.json({ error: '未授权访问' }, { status: 401 });
  }

  const { results: memories } = await env.DB.prepare(
    'SELECT id, author, year_label, year_num, story, display_key, original_key, created_at FROM memories ORDER BY created_at DESC, rowid DESC'
  ).all();

  const { results: comments } = await env.DB.prepare(
    'SELECT id, memory_id, author, content, created_at FROM comments ORDER BY rowid ASC'
  ).all();

  const commentMap = {};
  for (const c of comments || []) {
    if (!commentMap[c.memory_id]) commentMap[c.memory_id] = [];
    commentMap[c.memory_id].push({
      id: c.id,
      author: c.author,
      text: c.content,
      date: c.created_at
    });
  }

  const baseUrl = env.IMAGE_BASE_URL || '';
  const data = (memories || []).map(row => formatMemoryRow(row, commentMap[row.id] || [], baseUrl));
  return Response.json({ memories: data });
}

async function handleCreateMemory(request, env) {
  if (!getRoleFromHeader(request, env)) {
    return Response.json({ error: '未授权访问' }, { status: 401 });
  }

  let formData;
  try {
    formData = await request.formData();
  } catch (e) {
    return Response.json({ error: '表单解析失败' }, { status: 400 });
  }

  const author = String(formData.get('author') || '').trim();
  const yearLabel = String(formData.get('year') || '').trim();
  const story = String(formData.get('story') || '').trim();
  const displayFile = formData.get('displayImage');
  const originalFile = formData.get('originalImage');

  if (!author) {
    return Response.json({ error: '请填写你的名字' }, { status: 400 });
  }

  const hasDisplay = displayFile && typeof displayFile === 'object' && displayFile.size > 0;
  const hasOriginal = originalFile && typeof originalFile === 'object' && originalFile.size > 0;

  if (!hasDisplay && !hasOriginal && !story) {
    return Response.json({ error: '请至少选择一张照片或写一段小故事' }, { status: 400 });
  }

  const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString().slice(0, 10);
  const yearNum = extractYearNum(yearLabel);

  let displayKey = '';
  let originalKey = '';

  if (hasDisplay) {
    displayKey = `display/${id}.jpg`;
    await env.BUCKET.put(displayKey, displayFile.stream(), {
      httpMetadata: { contentType: displayFile.type || 'image/jpeg' }
    });
  }

  if (hasOriginal) {
    const ext = getExt(originalFile.name, originalFile.type);
    originalKey = `original/${id}.${ext}`;
    await env.BUCKET.put(originalKey, originalFile.stream(), {
      httpMetadata: { contentType: originalFile.type || 'image/jpeg' }
    });
  } else if (hasDisplay) {
    originalKey = displayKey;
  }

  await env.DB.prepare(
    'INSERT INTO memories (id, author, year_label, year_num, story, display_key, original_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, author, yearLabel, yearNum, story, displayKey, originalKey, createdAt).run();

  const item = formatMemoryRow(
    {
      id,
      author,
      year_label: yearLabel,
      year_num: yearNum,
      story,
      display_key: displayKey,
      original_key: originalKey,
      created_at: createdAt
    },
    [],
    env.IMAGE_BASE_URL || ''
  );

  return Response.json({ memory: item }, { status: 201 });
}

async function handleUpdateMemory(request, env, id) {
  if (getRoleFromHeader(request, env) !== 'admin') {
    return Response.json({ error: '仅管理员可编辑回忆' }, { status: 403 });
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return Response.json({ error: '请求格式错误' }, { status: 400 });
  }

  const author = String(body?.author || '').trim();
  const yearLabel = String(body?.year || '').trim();
  const story = String(body?.story || '').trim();
  if (!author) {
    return Response.json({ error: '上传者姓名不能为空' }, { status: 400 });
  }

  const existing = await env.DB.prepare(
    'SELECT id, display_key, original_key, created_at FROM memories WHERE id = ?'
  ).bind(id).first();

  if (!existing) {
    return Response.json({ error: '回忆不存在' }, { status: 404 });
  }

  const yearNum = extractYearNum(yearLabel);

  await env.DB.prepare(
    'UPDATE memories SET author = ?, year_label = ?, year_num = ?, story = ? WHERE id = ?'
  ).bind(author, yearLabel, yearNum, story, id).run();

  const { results: comments } = await env.DB.prepare(
    'SELECT id, author, content, created_at FROM comments WHERE memory_id = ? ORDER BY rowid ASC'
  ).bind(id).all();

  const formattedComments = (comments || []).map(c => ({
    id: c.id,
    author: c.author,
    text: c.content,
    date: c.created_at
  }));

  const updated = formatMemoryRow(
    {
      id: existing.id,
      author,
      year_label: yearLabel,
      year_num: yearNum,
      story,
      display_key: existing.display_key,
      original_key: existing.original_key,
      created_at: existing.created_at
    },
    formattedComments,
    env.IMAGE_BASE_URL || ''
  );

  return Response.json({ memory: updated });
}

async function handleDeleteMemory(request, env, id) {
  if (getRoleFromHeader(request, env) !== 'admin') {
    return Response.json({ error: '仅管理员可删除回忆' }, { status: 403 });
  }

  const row = await env.DB.prepare(
    'SELECT display_key, original_key FROM memories WHERE id = ?'
  ).bind(id).first();

  if (!row) {
    return Response.json({ error: '回忆不存在' }, { status: 404 });
  }

  if (row.display_key) await env.BUCKET.delete(row.display_key);
  if (row.original_key && row.original_key !== row.display_key) {
    await env.BUCKET.delete(row.original_key);
  }

  await env.DB.prepare('DELETE FROM comments WHERE memory_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM memories WHERE id = ?').bind(id).run();

  return Response.json({ ok: true });
}

async function handleCreateComment(request, env, memoryId) {
  if (!getRoleFromHeader(request, env)) {
    return Response.json({ error: '未授权访问' }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return Response.json({ error: '请求格式错误' }, { status: 400 });
  }

  const author = String(body?.author || '').trim();
  const content = String(body?.text || '').trim();
  if (!author || !content) {
    return Response.json({ error: '请填写你的名字和留言内容' }, { status: 400 });
  }

  const id = `c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString().slice(0, 10);

  await env.DB.prepare(
    'INSERT INTO comments (id, memory_id, author, content, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(id, memoryId, author, content, createdAt).run();

  return Response.json({
    comment: { id, author, text: content, date: createdAt }
  }, { status: 201 });
}

async function handleUpdateComment(request, env, commentId) {
  if (getRoleFromHeader(request, env) !== 'admin') {
    return Response.json({ error: '仅管理员可编辑留言' }, { status: 403 });
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return Response.json({ error: '请求格式错误' }, { status: 400 });
  }

  const author = String(body?.author || '').trim();
  const content = String(body?.text || '').trim();
  if (!author || !content) {
    return Response.json({ error: '留言者姓名和内容不能为空' }, { status: 400 });
  }

  const existing = await env.DB.prepare(
    'SELECT id, created_at FROM comments WHERE id = ?'
  ).bind(commentId).first();

  if (!existing) {
    return Response.json({ error: '留言不存在' }, { status: 404 });
  }

  await env.DB.prepare(
    'UPDATE comments SET author = ?, content = ? WHERE id = ?'
  ).bind(author, content, commentId).run();

  return Response.json({
    comment: { id: existing.id, author, text: content, date: existing.created_at }
  });
}

async function handleDeleteComment(request, env, commentId) {
  if (getRoleFromHeader(request, env) !== 'admin') {
    return Response.json({ error: '仅管理员可删除留言' }, { status: 403 });
  }

  await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(commentId).run();
  return Response.json({ ok: true });
}

async function handleDownload(request, env) {
  const url = new URL(request.url);
  const key = (url.searchParams.get('key') || '').trim();
  const passcode = url.searchParams.get('passcode') || request.headers.get('X-Passcode') || '';
  const filename = (url.searchParams.get('name') || 'ding_grandma_photo.jpg').replace(/["\r\n]/g, '');

  if (!matchPasscode(passcode, env)) {
    return new Response('未授权访问', { status: 401 });
  }
  if (!key || (!key.startsWith('original/') && !key.startsWith('display/'))) {
    return new Response('无效的文件路径', { status: 400 });
  }

  const obj = await env.BUCKET.get(key);
  if (!obj) {
    return new Response('照片不存在', { status: 404 });
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  return new Response(obj.body, { headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path === '/api/auth' && method === 'POST') {
      return handleAuth(request, env);
    }
    if (path === '/api/memories' && method === 'GET') {
      return handleGetMemories(request, env);
    }
    if (path === '/api/memories' && method === 'POST') {
      return handleCreateMemory(request, env);
    }
    if (path === '/api/download' && method === 'GET') {
      return handleDownload(request, env);
    }

    const commentCreateMatch = path.match(/^\/api\/memories\/([^/]+)\/comments$/);
    if (commentCreateMatch && method === 'POST') {
      return handleCreateComment(request, env, decodeURIComponent(commentCreateMatch[1]));
    }

    const commentItemMatch = path.match(/^\/api\/comments\/([^/]+)$/);
    if (commentItemMatch && method === 'PUT') {
      return handleUpdateComment(request, env, decodeURIComponent(commentItemMatch[1]));
    }
    if (commentItemMatch && method === 'DELETE') {
      return handleDeleteComment(request, env, decodeURIComponent(commentItemMatch[1]));
    }

    const memoryItemMatch = path.match(/^\/api\/memories\/([^/]+)$/);
    if (memoryItemMatch && method === 'PUT') {
      return handleUpdateMemory(request, env, decodeURIComponent(memoryItemMatch[1]));
    }
    if (memoryItemMatch && method === 'DELETE') {
      return handleDeleteMemory(request, env, decodeURIComponent(memoryItemMatch[1]));
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  }
};
