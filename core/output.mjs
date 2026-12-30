export function envelopeOk(command, data, meta = {}) {
  return {
    ok: true,
    command,
    data,
    error: null,
    meta: { timestamp: new Date().toISOString(), ...meta },
  };
}

export function envelopeErr(command, err, meta = {}) {
  return {
    ok: false,
    command: command || null,
    data: null,
    error: {
      code: err?.code || 'CLI_ERROR',
      message: err?.message || String(err),
      ...(err?.status ? { status: err.status } : {}),
      ...(err?.details !== undefined ? { details: err.details } : {}),
    },
    meta: { timestamp: new Date().toISOString(), ...meta },
  };
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value).replace(/\r?\n/g, ' ');
}

export function formatTable(data) {
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.records)
        ? data.records
        : Array.isArray(data?.entries)
          ? data.entries
          : Array.isArray(data?.devices)
            ? data.devices
            : Array.isArray(data?.jobs)
              ? data.jobs
              : null;

  if (!rows) {
    if (data && typeof data === 'object') {
      return Object.entries(data)
        .map(([k, v]) => `${k}: ${cellText(v)}`)
        .join('\n');
    }
    return cellText(data);
  }
  if (!rows.length) return '(空)';

  const keys = [...new Set(rows.slice(0, 50).flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : ['value'])))].slice(0, 10);
  const matrix = rows.map((r) =>
    keys.map((k) => {
      const text = cellText(r && typeof r === 'object' ? r[k] : r);
      return text.length > 48 ? `${text.slice(0, 45)}...` : text;
    })
  );
  const widths = keys.map((k, i) => Math.max(k.length, ...matrix.map((row) => row[i].length)));
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  return [line(keys), sep, ...matrix.map(line)].join('\n');
}

export function emit(payload, { table = false } = {}) {
  if (table) {
    if (!payload.ok) {
      process.stderr.write(`[${payload.error.code}] ${payload.error.message}\n`);
      return;
    }
    process.stdout.write(`${formatTable(payload.data)}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}
