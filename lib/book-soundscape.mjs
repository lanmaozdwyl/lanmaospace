import {readerAccountKey} from './reader-account.mjs';
import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID} from './ambient.mjs?v=20261213h';

export const BOOK_SOUNDSCAPE_KEY = 'lanmao_reader_book_sound_v1';
export const BOOK_SOUND_PREFS_KEY = 'lanmao_reader_book_sound_prefs_v1';

const VALID_SOUND_IDS = new Set(AMBIENT_SOUNDS.map(sound => sound.id));
const MAX_BOOK_SOUNDS = 500;

function isSafeBookId(bookId) {
    return typeof bookId === 'string'
        && bookId.length > 0
        && bookId.length <= 200
        && !Object.hasOwn(Object.prototype, bookId)
        && !['__proto__', 'constructor', 'prototype'].includes(bookId);
}

export function normalizeBookSoundEntry(raw, fallbackNow = Date.now()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const sceneId = typeof raw.sceneId === 'string'
        ? raw.sceneId
        : (typeof raw.main === 'string' ? raw.main : '');
    if (!sceneId || sceneId === LOCAL_AMBIENT_ID || !VALID_SOUND_IDS.has(sceneId)) return null;

    let tracks;
    if (Array.isArray(raw.tracks) && raw.tracks.length === 2) {
        const seen = new Set([sceneId]);
        const valid = raw.tracks.every(item =>
            item && typeof item === 'object'
            && typeof item.id === 'string'
            && (!item.id || VALID_SOUND_IDS.has(item.id))
        );
        if (valid) {
            tracks = raw.tracks.map(item => {
                const id = item.id && !seen.has(item.id) ? item.id : '';
                if (id) seen.add(id);
                const levelNum = Number(item.level);
                const level = Number.isFinite(levelNum) ? Math.max(0, Math.min(100, Math.round(levelNum))) : (id ? 40 : 0);
                return {id, level};
            });
        }
    }

    const updatedAtNum = Number(raw.updatedAt);
    const fallback = Number.isFinite(Number(fallbackNow)) && Number(fallbackNow) > 0 ? Math.round(Number(fallbackNow)) : 1;
    const updatedAt = Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? Math.round(updatedAtNum) : fallback;

    const entry = {sceneId, updatedAt};
    if (tracks) entry.tracks = tracks;
    if (typeof raw.weather === 'boolean') entry.weather = raw.weather;
    if (typeof raw.focusArc === 'boolean') entry.focusArc = raw.focusArc;
    if (typeof raw.drift === 'boolean') entry.drift = raw.drift;
    return entry;
}

export function normalizeBookSoundMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const entries = [];
    for (const [bookId, value] of Object.entries(raw)) {
        if (!isSafeBookId(bookId)) continue;
        const normalized = normalizeBookSoundEntry(value);
        if (normalized) entries.push([bookId, normalized]);
    }
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const out = {};
    for (const [bookId, entry] of entries.slice(0, MAX_BOOK_SOUNDS)) {
        out[bookId] = entry;
    }
    return out;
}

export function readBookSoundMap(storage, userId) {
    try {
        if (!storage || typeof storage.getItem !== 'function') return {};
        const key = readerAccountKey(BOOK_SOUNDSCAPE_KEY, userId);
        const raw = storage.getItem(key);
        return raw ? normalizeBookSoundMap(JSON.parse(raw)) : {};
    } catch {
        return {};
    }
}

export function writeBookSoundMap(storage, userId, map) {
    try {
        if (!storage || typeof storage.setItem !== 'function') return false;
        const key = readerAccountKey(BOOK_SOUNDSCAPE_KEY, userId);
        const clean = normalizeBookSoundMap(map);
        storage.setItem(key, JSON.stringify(clean));
        return true;
    } catch {
        return false;
    }
}

export function getBookSound(storage, userId, bookId) {
    if (!isSafeBookId(bookId)) return null;
    const map = readBookSoundMap(storage, userId);
    return Object.hasOwn(map, bookId) ? map[bookId] : null;
}

export function saveBookSound(storage, userId, bookId, entry, now = Date.now()) {
    if (!isSafeBookId(bookId)) return null;
    const normalized = normalizeBookSoundEntry(entry, now);
    if (!normalized) return null;
    const map = readBookSoundMap(storage, userId);
    map[bookId] = normalized;
    return writeBookSoundMap(storage, userId, map) ? normalized : null;
}

export function removeBookSound(storage, userId, bookId) {
    if (!isSafeBookId(bookId)) return false;
    const map = readBookSoundMap(storage, userId);
    if (!Object.hasOwn(map, bookId)) return true;
    delete map[bookId];
    return writeBookSoundMap(storage, userId, map);
}

export function mergeBookSoundMaps(existing, incoming) {
    const base = normalizeBookSoundMap(existing);
    const next = normalizeBookSoundMap(incoming);
    const merged = {...base};
    for (const [bookId, entry] of Object.entries(next)) {
        if (!Object.hasOwn(merged, bookId) || entry.updatedAt > merged[bookId].updatedAt) {
            merged[bookId] = entry;
        }
    }
    return normalizeBookSoundMap(merged);
}

export function readBookSoundPrefs(storage, userId) {
    try {
        if (!storage || typeof storage.getItem !== 'function') return {remember: true, autoSwitch: true};
        const key = readerAccountKey(BOOK_SOUND_PREFS_KEY, userId);
        const raw = storage.getItem(key);
        if (!raw) return {remember: true, autoSwitch: true};
        const parsed = JSON.parse(raw);
        return {
            remember: parsed?.remember !== false,
            autoSwitch: parsed?.autoSwitch !== false,
        };
    } catch {
        return {remember: true, autoSwitch: true};
    }
}

export function saveBookSoundPrefs(storage, userId, prefs) {
    try {
        if (!storage || typeof storage.setItem !== 'function') return false;
        const key = readerAccountKey(BOOK_SOUND_PREFS_KEY, userId);
        const clean = {
            remember: prefs?.remember !== false,
            autoSwitch: prefs?.autoSwitch !== false,
        };
        storage.setItem(key, JSON.stringify(clean));
        return true;
    } catch {
        return false;
    }
}
