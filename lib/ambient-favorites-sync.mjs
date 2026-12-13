export const AMBIENT_FAVORITES_TABLE = 'user_ambient_favorites';
export const MAX_AMBIENT_FAVORITES = 50;
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function clampUnit(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, Math.round(num * 1000) / 1000));
}

function clampPanValue(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(-1, Math.min(1, Math.round(num * 1000) / 1000));
}

function clampTrackLevel(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function parseTimestamp(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : null;
  }
  return null;
}

function normalizeTracksArray(rawTracks, allowFallback = false) {
  if (!Array.isArray(rawTracks) || rawTracks.length !== 2) {
    return allowFallback ? [{ id: '', level: 0 }, { id: '', level: 0 }] : null;
  }
  const normalized = [];
  for (const item of rawTracks) {
    if (!item || typeof item !== 'object') {
      if (!allowFallback) return null;
      normalized.push({ id: '', level: 0 });
      continue;
    }
    const level = clampTrackLevel(item.level);
    if (level === null) {
      if (!allowFallback) return null;
      normalized.push({ id: '', level: 0 });
      continue;
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    normalized.push({ id, level });
  }
  return normalized;
}

function normalizeSpatialTracksArray(rawArray) {
  if (!Array.isArray(rawArray) || rawArray.length !== 2) {
    return undefined;
  }
  const normalized = [];
  for (const entry of rawArray) {
    if (!entry || typeof entry !== 'object') return undefined;
    normalized.push({
      pan: clampPanValue(entry.pan, 0),
      depth: clampUnit(entry.depth, 0)
    });
  }
  return normalized;
}

export function normalizeFavoriteRecord(raw, { defaultUpdatedAt = 0 } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 32) return null;
  const updatedAt = parseTimestamp(raw.updatedAt);
  const deletedAt = parseTimestamp(raw.deletedAt);
  const isDeleted = deletedAt !== null && deletedAt > 0;
  const main = typeof raw.main === 'string' && raw.main.trim() ? raw.main.trim() : (isDeleted ? 'rain-light' : '');
  if (!main) return null;
  const tracks = normalizeTracksArray(raw.tracks, isDeleted);
  if (!tracks) return null;

  const record = {
    name,
    main,
    alpha: Boolean(raw.alpha),
    drift: raw.drift !== false,
    focusArc: raw.focusArc === true,
    weather: raw.weather === true,
    spatial: raw.spatial === true,
    tracks,
    updatedAt: updatedAt !== null ? updatedAt : defaultUpdatedAt
  };
  if (typeof raw.visual === 'boolean') {
    record.visual = raw.visual;
  }
  const spatialTracks = normalizeSpatialTracksArray(raw.spatialTracks);
  if (spatialTracks) {
    record.spatialTracks = spatialTracks;
  }
  if (isDeleted) {
    record.deletedAt = deletedAt;
    if (record.updatedAt < deletedAt) record.updatedAt = deletedAt;
  }
  return record;
}

function effectiveTimestamp(record) {
  return Math.max(record?.updatedAt || 0, record?.deletedAt || 0);
}

function cloneConfigForRow(record) {
  const config = {
    main: record.main,
    alpha: Boolean(record.alpha),
    drift: record.drift !== false,
    focusArc: record.focusArc === true,
    weather: record.weather === true,
    spatial: record.spatial === true,
    tracks: record.tracks.map((item) => ({ id: item.id, level: item.level }))
  };
  if (typeof record.visual === 'boolean') {
    config.visual = record.visual;
  }
  if (Array.isArray(record.spatialTracks) && record.spatialTracks.length === 2) {
    config.spatialTracks = record.spatialTracks.map((slot) => ({
      pan: clampPanValue(slot.pan, 0),
      depth: clampUnit(slot.depth, 0)
    }));
  }
  return config;
}

export function isFavoritesSchemaMissing(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (code === 'PGRST205' || code === 'PGRST204' || code === '42P01' || code === '42703') {
    return true;
  }
  const msg = String(error.message || error.details || '').toLowerCase();
  return msg.includes(AMBIENT_FAVORITES_TABLE) && (
    msg.includes('does not exist') ||
    msg.includes('not found') ||
    msg.includes('could not find') ||
    msg.includes('schema cache')
  );
}

export function rowToFavoriteRecord(row) {
  if (!row || typeof row !== 'object') return null;
  const config = row.config && typeof row.config === 'object' ? row.config : {};
  return normalizeFavoriteRecord({
    ...config,
    name: row.name,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at
  });
}

export function favoriteRecordToRow(record, userId, now = Date.now()) {
  if (!userId) return null;
  const norm = normalizeFavoriteRecord(record);
  if (!norm) return null;
  const updatedMs = norm.updatedAt > 0 ? norm.updatedAt : now;
  const deletedMs = norm.deletedAt && norm.deletedAt > 0 ? norm.deletedAt : null;
  return {
    user_id: userId,
    name: norm.name,
    config: cloneConfigForRow(norm),
    updated_at: new Date(updatedMs).toISOString(),
    deleted_at: deletedMs ? new Date(deletedMs).toISOString() : null
  };
}

function pickPreferredRecord(prev, candidate, candidateIsRemote) {
  if (!prev) return candidate;
  const prevTs = effectiveTimestamp(prev);
  const nextTs = effectiveTimestamp(candidate);
  if (nextTs > prevTs) return candidate;
  if (nextTs < prevTs) return prev;
  const prevDeleted = Boolean(prev.deletedAt);
  const nextDeleted = Boolean(candidate.deletedAt);
  if (prevDeleted !== nextDeleted) {
    return nextDeleted ? candidate : prev;
  }
  return candidateIsRemote ? candidate : prev;
}

export function mergeFavoriteRecords(localRecords = [], remoteRecords = [], {
  now = Date.now(),
  maxActive = MAX_AMBIENT_FAVORITES,
  tombstoneTtlMs = TOMBSTONE_TTL_MS
} = {}) {
  const byName = new Map();
  const order = [];
  const remoteByName = new Map();

  for (const item of Array.isArray(localRecords) ? localRecords : []) {
    const norm = normalizeFavoriteRecord(item);
    if (!norm) continue;
    if (!byName.has(norm.name)) order.push(norm.name);
    byName.set(norm.name, pickPreferredRecord(byName.get(norm.name), norm, false));
  }

  for (const item of Array.isArray(remoteRecords) ? remoteRecords : []) {
    const norm = normalizeFavoriteRecord(item);
    if (!norm) continue;
    remoteByName.set(norm.name, pickPreferredRecord(remoteByName.get(norm.name), norm, true));
    if (!byName.has(norm.name)) order.push(norm.name);
    byName.set(norm.name, pickPreferredRecord(byName.get(norm.name), norm, true));
  }

  const activeAll = [];
  const tombstones = [];

  for (const name of order) {
    const rec = byName.get(name);
    if (!rec) continue;
    if (rec.deletedAt != null) {
      if ((now - rec.deletedAt) <= tombstoneTtlMs) {
        tombstones.push(rec);
      }
      continue;
    }
    activeAll.push(rec);
  }

  let active = activeAll;
  if (activeAll.length > maxActive) {
    const keepNames = new Set(
      [...activeAll]
        .sort((a, b) => (b.updatedAt - a.updatedAt) || a.name.localeCompare(b.name))
        .slice(0, maxActive)
        .map((item) => item.name)
    );
    active = activeAll.filter((item) => keepNames.has(item.name));
  }

  const records = [...active, ...tombstones];
  const toPush = [];
  for (const rec of records) {
    const remote = remoteByName.get(rec.name);
    if (!remote) {
      if (rec.deletedAt == null) toPush.push(rec);
      continue;
    }
    const mergedTs = effectiveTimestamp(rec);
    const remoteTs = effectiveTimestamp(remote);
    if (mergedTs > remoteTs || (mergedTs === remoteTs && Boolean(rec.deletedAt) && !remote.deletedAt)) {
      toPush.push(rec);
    }
  }

  return {
    active,
    records,
    toPush
  };
}

export function createAmbientFavoritesSync({
  getClient = () => null,
  now = () => Date.now()
} = {}) {
  async function sync({ userId, localRecords = [] } = {}) {
    const stamp = now();
    const localOnly = mergeFavoriteRecords(localRecords, [], { now: stamp });
    if (!userId) {
      return {
        status: 'signed-out',
        active: localOnly.active,
        records: localOnly.records,
        pushed: 0,
        pulled: 0
      };
    }

    const client = typeof getClient === 'function' ? getClient() : getClient;
    if (!client || typeof client.from !== 'function') {
      return {
        status: 'unavailable',
        active: localOnly.active,
        records: localOnly.records,
        pushed: 0,
        pulled: 0
      };
    }

    try {
      const { data, error } = await client
        .from(AMBIENT_FAVORITES_TABLE)
        .select('name, config, updated_at, deleted_at')
        .eq('user_id', userId);

      if (error) {
        return {
          status: isFavoritesSchemaMissing(error) ? 'schema-missing' : 'offline',
          error,
          active: localOnly.active,
          records: localOnly.records,
          pushed: 0,
          pulled: 0
        };
      }

      const remoteRecords = (Array.isArray(data) ? data : [])
        .map(rowToFavoriteRecord)
        .filter(Boolean);
      const merged = mergeFavoriteRecords(localRecords, remoteRecords, { now: stamp });

      if (merged.toPush.length === 0) {
        return {
          status: 'synced',
          active: merged.active,
          records: merged.records,
          pushed: 0,
          pulled: remoteRecords.length,
          syncedAt: stamp
        };
      }

      const pushStamp = now();
      const rows = [];
      for (const rec of merged.toPush) {
        if (!rec.updatedAt) rec.updatedAt = pushStamp;
        const row = favoriteRecordToRow(rec, userId, pushStamp);
        if (row) rows.push(row);
      }

      if (rows.length > 0) {
        const { error: pushError } = await client
          .from(AMBIENT_FAVORITES_TABLE)
          .upsert(rows, { onConflict: 'user_id,name' });

        if (pushError) {
          return {
            status: isFavoritesSchemaMissing(pushError) ? 'schema-missing' : 'partial',
            error: pushError,
            active: merged.active,
            records: merged.records,
            pushed: 0,
            pulled: remoteRecords.length
          };
        }
      }

      return {
        status: 'synced',
        active: merged.active,
        records: merged.records,
        pushed: rows.length,
        pulled: remoteRecords.length,
        syncedAt: pushStamp
      };
    } catch (error) {
      return {
        status: 'offline',
        error,
        active: localOnly.active,
        records: localOnly.records,
        pushed: 0,
        pulled: 0
      };
    }
  }

  async function pushRecord({ userId, record } = {}) {
    if (!userId) return { status: 'signed-out' };
    const client = typeof getClient === 'function' ? getClient() : getClient;
    if (!client || typeof client.from !== 'function') {
      return { status: 'unavailable' };
    }
    const stamp = now();
    const row = favoriteRecordToRow(record, userId, stamp);
    if (!row) return { status: 'invalid' };
    try {
      const { error } = await client
        .from(AMBIENT_FAVORITES_TABLE)
        .upsert(row, { onConflict: 'user_id,name' });
      if (error) {
        return {
          status: isFavoritesSchemaMissing(error) ? 'schema-missing' : 'error',
          error
        };
      }
      return { status: 'synced', syncedAt: stamp };
    } catch (error) {
      return { status: 'offline', error };
    }
  }

  return {
    sync,
    pushRecord
  };
}
