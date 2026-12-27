'use strict';

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function isCalendarDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function decimal(value, message) {
  if (!['number', 'string'].includes(typeof value) || !Number.isFinite(Number(value)) ||
      (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) fail(message);
  return Number(value);
}

module.exports = { fail, isCalendarDate, decimal };
