'use strict';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

// Pagination is opt-in so existing desktop list callers keep their full-list contract.
function parsePagination(query = {}) {
  const cursorRequested = query.cursor != null;
  const requested = cursorRequested || query.limit != null || query.offset != null;
  if (!requested) return null;

  if (cursorRequested && query.offset != null) throw invalid('cursor and offset cannot be used together');

  const limit = query.limit == null || query.limit === '' ? DEFAULT_LIMIT : Number(query.limit);
  const offset = query.offset == null || query.offset === '' ? 0 : Number(query.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  if (!cursorRequested && (!Number.isInteger(offset) || offset < 0)) throw invalid('offset must be a non-negative integer');
  return cursorRequested ? { limit, cursor: decodeCursor(query.cursor) } : { limit, offset };
}

function decodeCursor(value) {
  if (value === '') return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!parsed || parsed.v !== 1 || typeof parsed.sort !== 'string' || !parsed.sort || typeof parsed.id !== 'string' || !parsed.id) throw new Error();
    return parsed;
  } catch { throw invalid('Invalid cursor'); }
}

function encodeCursor(row, { sortColumn, idColumn = 'id' }) {
  const sort = row?.[sortColumn];
  const id = row?.[idColumn];
  if (sort == null || id == null) return null;
  return Buffer.from(JSON.stringify({ v: 1, sort: String(sort), id: String(id) })).toString('base64url');
}

function appendCursorFilter(sql, params, page, { sortColumn, idColumn = 'id' }) {
  if (!page?.cursor) return sql;
  params.push(page.cursor.sort, page.cursor.sort, page.cursor.id);
  return `${sql} AND (${sortColumn} < $${params.length - 2} OR (${sortColumn} = $${params.length - 1} AND ${idColumn} < $${params.length}))`;
}

function appendPagination(sql, params, page) {
  if (!page) return sql;
  params.push(page.limit + 1);
  if (page.cursor !== undefined) return `${sql} LIMIT $${params.length}`;
  params.push(page.offset);
  return `${sql} LIMIT $${params.length - 1} OFFSET $${params.length}`;
}

function pageResult(rows, page, map = row => row, cursorOptions) {
  if (!page) return { data: rows.map(map) };
  const hasMore = rows.length > page.limit;
  const data = rows.slice(0, page.limit).map(map);
  if (page.cursor !== undefined) {
    const lastRow = hasMore ? rows[page.limit - 1] : null;
    return {
      data,
      pagination: { limit: page.limit, count: data.length, hasMore, nextCursor: lastRow ? encodeCursor(lastRow, cursorOptions) : null },
    };
  }
  return {
    data,
    pagination: { limit: page.limit, offset: page.offset, count: data.length, hasMore },
  };
}

module.exports = { appendCursorFilter, appendPagination, pageResult, parsePagination, DEFAULT_LIMIT, MAX_LIMIT };
