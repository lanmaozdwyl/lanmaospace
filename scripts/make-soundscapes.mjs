// Generate original synthetic loops. Usage: node scripts/make-soundscapes.mjs path/to/ffmpeg [--only <id>]
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const dir = new URL('../audio/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir)));
const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const onlyId = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
const onlySet = onlyId ? new Set(onlyId.split(',').map(s => s.trim()).filter(Boolean)) : null;
const ff = args.find((arg, idx) => idx !== onlyIdx && idx !== onlyIdx + 1) || 'ffmpeg';

let seed = 16842;
function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
}

function runFfmpeg(ffmpegBin, ffmpegArgs, input) {
    const result = spawnSync(ffmpegBin, ['-v', 'error', ...ffmpegArgs], {input, maxBuffer: 32e6});
    if (result.status !== 0) throw Error(result.error || result.stderr.toString());
    return result.stdout;
}

function makeStandardLoop(id, rate = 32000, seconds = 44) {
    const frames = rate * seconds;
    const samples = new Float32Array(frames);
    let bass = 0, mid = 0, air = 0, ember = 0;
    for (let i = 0; i < frames; i++) {
        const t = i / rate, white = noise();
        bass += .009 * (white - bass);
        mid += .075 * (white - mid);
        air += .32 * (white - air);
        ember *= .997;
        if (id === 'campfire' && noise() > .9998) ember = .25 + .45 * Math.abs(noise());
        const wave = hz => Math.sin(2 * Math.PI * hz * t);
        let value;
        if (id === 'campfire') value = bass * (.95 + .22 * wave(.18)) + mid * .12 + air * ember;
        if (id === 'soft-fan') value = .9 * bass + .14 * mid + .014 * wave(82) * (1 + .15 * wave(1.1));
        if (id === 'pink-noise') value = .85 * bass + .19 * mid + .08 * air + .014 * white;
        if (id === 'night-train') {
            const beat = t % 1.38;
            const wheel = Math.exp(-beat * 23) + (beat > .19 ? Math.exp(-23 * (beat - .19)) : 0);
            value = bass * (.8 + .28 * wheel) + .011 * wave(67) + wheel * (.041 * wave(103) + .10 * mid);
        }
        samples[i] = .55 * Math.tanh(value / .55) * Math.min(1, i / 320, (frames - 1 - i) / 320);
    }
    return {samples, channels: 1, rate, bitrate: '64k', comment: ''};
}

function midiToHz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
}

function makeSummerCoastLoop(rate = 32000, seconds = 48) {
    const frames = rate * seconds;
    const left = new Float64Array(frames);
    const right = new Float64Array(frames);

    function addVoice(startSec, midi, amp, baseTau, partials, panOverride = null) {
        const freq = midiToHz(midi);
        const dur = Math.min(seconds - 0.5, baseTau * 4.5);
        const len = Math.floor(dur * rate);
        const startIdx = Math.floor(startSec * rate);
        const attackSamples = Math.max(1, Math.floor(0.016 * rate));
        const pan = panOverride ?? Math.max(0.22, Math.min(0.78, 0.5 + (midi - 64) * 0.016));
        const gainL = Math.cos(pan * Math.PI * 0.5);
        const gainR = Math.sin(pan * Math.PI * 0.5);
        for (let n = 0; n < len; n++) {
            const t = n / rate;
            const att = n < attackSamples ? n / attackSamples : 1;
            const rel = n > len - rate * 0.15 ? (len - n) / (rate * 0.15) : 1;
            let sample = 0;
            for (let k = 0; k < partials.length; k++) {
                const harmonic = k + 1;
                const tau = baseTau / Math.pow(harmonic, 1.35);
                sample += partials[k] * Math.sin(2 * Math.PI * freq * harmonic * t) * Math.exp(-t / tau);
            }
            const v = sample * amp * att * rel;
            const idx = (startIdx + n) % frames;
            left[idx] += v * gainL;
            right[idx] += v * gainR;
        }
    }

    // 8 bars * 6.0s = 48.0s seamless loop (~80 BPM feel, spacious phrasing)
    // Original progression: Cmaj9 -> Fmaj7 -> Am9 -> G6 -> Dm9 -> Em7 -> Fmaj7 -> G6add9
    const bars = [
        {bass: 48, arp: [55, 59, 62, 64], melody: [[0.75, 76, 0.24, 3.0], [2.25, 74, 0.20, 2.5], [3.75, 72, 0.22, 3.0]]},
        {bass: 41, arp: [53, 57, 60, 64], melody: [[0.75, 72, 0.21, 2.8], [3.0, 69, 0.23, 3.2]]},
        {bass: 45, arp: [52, 59, 60, 64], melody: [[0.75, 76, 0.23, 3.0], [2.25, 79, 0.20, 2.6], [4.5, 76, 0.19, 2.6]]},
        {bass: 43, arp: [50, 55, 59, 64], melody: [[1.5, 74, 0.22, 3.2], [3.75, 71, 0.20, 3.0]]},
        {bass: 50, arp: [57, 60, 64, 65], melody: [[0.75, 77, 0.22, 2.9], [2.25, 76, 0.21, 2.6], [3.75, 74, 0.21, 3.0]]},
        {bass: 40, arp: [52, 59, 62, 67], melody: [[1.5, 74, 0.21, 3.0], [3.75, 72, 0.20, 2.8]]},
        {bass: 41, arp: [53, 57, 60, 64], melody: [[0.75, 72, 0.22, 2.8], [2.25, 74, 0.21, 2.5], [3.75, 76, 0.23, 3.2]]},
        {bass: 43, arp: [50, 57, 59, 64], melody: [[1.5, 74, 0.22, 3.4], [4.5, 72, 0.18, 2.8]]},
    ];
    const pianoPartials = [1, 0.26, 0.075, 0.02];
    const pluckPartials = [1, 0.20, 0.04];

    bars.forEach((bar, barIdx) => {
        const t0 = barIdx * 6.0;
        // Soft nylon pluck bass & fifth bed
        addVoice(t0, bar.bass, 0.20, 3.6, pluckPartials, 0.48);
        addVoice(t0 + 3.0, bar.bass + 7, 0.13, 2.6, pluckPartials, 0.52);
        // Gentle felt piano arpeggio
        bar.arp.forEach((note, step) => {
            addVoice(t0 + step * 0.75, note, 0.15, 2.9, pianoPartials);
            if (step === 1 || step === 2) {
                addVoice(t0 + 3.0 + step * 0.75, note, 0.11, 2.5, pianoPartials);
            }
        });
        // Sparse lyrical upper notes
        for (const [offset, note, amp, tau] of bar.melody) {
            addVoice(t0 + offset, note, amp, tau, pianoPartials);
        }
    });

    // Circular multi-tap stereo reverb so bar 8 tails flow seamlessly into bar 1
    const wetL = new Float64Array(frames);
    const wetR = new Float64Array(frames);
    const taps = [
        [Math.floor(0.053 * rate), 0.16, true],
        [Math.floor(0.089 * rate), 0.13, false],
        [Math.floor(0.137 * rate), 0.11, true],
        [Math.floor(0.211 * rate), 0.09, false],
        [Math.floor(0.317 * rate), 0.07, true],
        [Math.floor(0.461 * rate), 0.05, false],
    ];
    for (let i = 0; i < frames; i++) {
        let sumL = 0, sumR = 0;
        for (const [delay, gain, swap] of taps) {
            const srcIdx = (i - delay + frames) % frames;
            sumL += (swap ? right[srcIdx] : left[srcIdx]) * gain;
            sumR += (swap ? left[srcIdx] : right[srcIdx]) * gain;
        }
        wetL[i] = left[i] * 0.88 + sumL;
        wetR[i] = right[i] * 0.88 + sumR;
    }

    // Gentle coastal surf / sea breeze bed (exact 5 swell cycles in 48s + 3s crossfade for seamless loop)
    const surfOverlap = 3 * rate;
    const surfTotal = frames + surfOverlap;
    const surfL = new Float64Array(surfTotal);
    const surfR = new Float64Array(surfTotal);
    let bL = 0, mL = 0, bR = 0, mR = 0;
    for (let k = -2 * rate; k < surfTotal; k++) {
        const w1 = noise();
        const w2 = noise();
        bL += 0.011 * (w1 - bL);
        mL += 0.065 * (w1 - mL);
        bR += 0.011 * (w2 - bR);
        mR += 0.065 * (w2 - mR);
        if (k >= 0) {
            const t = (k % frames) / rate;
            const swell = 0.55 + 0.45 * Math.sin(2 * Math.PI * (5 / seconds) * t - 0.8);
            const swellR = 0.55 + 0.45 * Math.sin(2 * Math.PI * (5 / seconds) * t - 0.55);
            surfL[k] = (bL * 0.82 + mL * 0.16) * swell * 0.34;
            surfR[k] = (bR * 0.82 + mR * 0.16) * swellR * 0.34;
        }
    }
    for (let i = 0; i < surfOverlap; i++) {
        const w = i / surfOverlap;
        surfL[i] = surfL[frames + i] * (1 - w) + surfL[i] * w;
        surfR[i] = surfR[frames + i] * (1 - w) + surfR[i] * w;
    }

    // Mix + warm low-pass (~5200 Hz) & gentle DC/45Hz high-pass with circular pre-roll
    const mixL = new Float64Array(frames);
    const mixR = new Float64Array(frames);
    for (let i = 0; i < frames; i++) {
        mixL[i] = wetL[i] + surfL[i];
        mixR[i] = wetR[i] + surfR[i];
    }
    const lpAlpha = 1 - Math.exp(-2 * Math.PI * 5200 / rate);
    const hpAlpha = Math.exp(-2 * Math.PI * 45 / rate);
    let lpL = 0, lpR = 0, hpPrevInL = 0, hpPrevOutL = 0, hpPrevInR = 0, hpPrevOutR = 0;
    const preRoll = rate;
    for (let k = -preRoll; k < frames; k++) {
        const idx = (k + frames) % frames;
        lpL += lpAlpha * (mixL[idx] - lpL);
        lpR += lpAlpha * (mixR[idx] - lpR);
        const hL = hpAlpha * (hpPrevOutL + lpL - hpPrevInL);
        hpPrevInL = lpL;
        hpPrevOutL = hL;
        const hR = hpAlpha * (hpPrevOutR + lpR - hpPrevInR);
        hpPrevInR = lpR;
        hpPrevOutR = hR;
        if (k >= 0) {
            mixL[k] = hL;
            mixR[k] = hR;
        }
    }

    // Normalize RMS ~0.080 and soft-limit well below 0.85
    let sumSq = 0;
    for (let i = 0; i < frames; i++) sumSq += mixL[i] * mixL[i] + mixR[i] * mixR[i];
    const currentRms = Math.sqrt(sumSq / (2 * frames));
    const scale = 0.082 / Math.max(currentRms, 1e-8);
    const stereo = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) {
        const edge = Math.min(1, i / 96, (frames - 1 - i) / 96);
        stereo[i * 2] = 0.55 * Math.tanh((mixL[i] * scale) / 0.55) * edge;
        stereo[i * 2 + 1] = 0.55 * Math.tanh((mixR[i] * scale) / 0.55) * edge;
    }
    return {
        samples: stereo,
        channels: 2,
        rate,
        bitrate: '96k',
        comment: 'Credits: AUDIO-SOURCES.md; original summer-coast loop by Lanmao Space',
    };
}

function applyCircularReverb(left, right, rate, frames, wetGain = 1.0) {
    const wetL = new Float64Array(frames);
    const wetR = new Float64Array(frames);
    const taps = [
        [Math.floor(0.053 * rate), 0.16 * wetGain, true],
        [Math.floor(0.089 * rate), 0.13 * wetGain, false],
        [Math.floor(0.137 * rate), 0.11 * wetGain, true],
        [Math.floor(0.211 * rate), 0.09 * wetGain, false],
        [Math.floor(0.317 * rate), 0.07 * wetGain, true],
        [Math.floor(0.461 * rate), 0.05 * wetGain, false],
    ];
    for (let i = 0; i < frames; i++) {
        let sumL = 0, sumR = 0;
        for (const [delay, gain, swap] of taps) {
            const srcIdx = (i - delay + frames) % frames;
            sumL += (swap ? right[srcIdx] : left[srcIdx]) * gain;
            sumR += (swap ? left[srcIdx] : right[srcIdx]) * gain;
        }
        wetL[i] = left[i] * 0.88 + sumL;
        wetR[i] = right[i] * 0.88 + sumR;
    }
    return [wetL, wetR];
}

function masterStereoLoop(left, right, rate, frames, {lpHz = 4600, targetRms = 0.075, comment = ''}) {
    const mixL = new Float64Array(frames);
    const mixR = new Float64Array(frames);
    const lpAlpha = 1 - Math.exp(-2 * Math.PI * lpHz / rate);
    const hpAlpha = Math.exp(-2 * Math.PI * 45 / rate);
    let lpL = 0, lpR = 0, hpPrevInL = 0, hpPrevOutL = 0, hpPrevInR = 0, hpPrevOutR = 0;
    for (let k = -rate; k < frames; k++) {
        const idx = (k + frames) % frames;
        lpL += lpAlpha * (left[idx] - lpL);
        lpR += lpAlpha * (right[idx] - lpR);
        const hL = hpAlpha * (hpPrevOutL + lpL - hpPrevInL);
        hpPrevInL = lpL;
        hpPrevOutL = hL;
        const hR = hpAlpha * (hpPrevOutR + lpR - hpPrevInR);
        hpPrevInR = lpR;
        hpPrevOutR = hR;
        if (k >= 0) {
            mixL[k] = hL;
            mixR[k] = hR;
        }
    }
    let sumSq = 0;
    for (let i = 0; i < frames; i++) sumSq += mixL[i] * mixL[i] + mixR[i] * mixR[i];
    const currentRms = Math.sqrt(sumSq / (2 * frames));
    const scale = targetRms / Math.max(currentRms, 1e-8);
    const stereo = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) {
        const edge = Math.min(1, i / 96, (frames - 1 - i) / 96);
        stereo[i * 2] = 0.55 * Math.tanh((mixL[i] * scale) / 0.55) * edge;
        stereo[i * 2 + 1] = 0.55 * Math.tanh((mixR[i] * scale) / 0.55) * edge;
    }
    return {samples: stereo, channels: 2, rate, bitrate: '96k', comment};
}

function addFeltVoice(left, right, rate, frames, startSec, midi, amp, baseTau, partials, panOverride = null) {
    const freq = midiToHz(midi);
    const len = Math.floor(Math.min(frames / rate - 0.5, baseTau * 4.5) * rate);
    const startIdx = Math.floor(startSec * rate);
    const attackSamples = Math.max(1, Math.floor(0.016 * rate));
    const pan = panOverride ?? Math.max(0.22, Math.min(0.78, 0.5 + (midi - 64) * 0.016));
    const gainL = Math.cos(pan * Math.PI * 0.5);
    const gainR = Math.sin(pan * Math.PI * 0.5);
    for (let n = 0; n < len; n++) {
        const t = n / rate;
        const att = n < attackSamples ? n / attackSamples : 1;
        const rel = n > len - rate * 0.15 ? (len - n) / (rate * 0.15) : 1;
        let sample = 0;
        for (let k = 0; k < partials.length; k++) {
            const harmonic = k + 1;
            const tau = baseTau / Math.pow(harmonic, 1.35);
            sample += partials[k] * Math.sin(2 * Math.PI * freq * harmonic * t) * Math.exp(-t / tau);
        }
        const v = sample * amp * att * rel;
        const idx = (startIdx + n) % frames;
        left[idx] += v * gainL;
        right[idx] += v * gainR;
    }
}

function addKarplusGuitar(left, right, rate, frames, startSec, midi, amp, durSec = 3.2, damping = 0.9965, panOverride = null) {
    const freq = midiToHz(midi);
    const periodFloat = rate / freq - 0.5;
    const pInt = Math.max(2, Math.floor(periodFloat));
    const frac = periodFloat - pInt;
    const delay = new Float64Array(pInt + 2);
    // Soft thumb/finger pluck: warm low-passed burst
    let burstLp = 0;
    for (let i = 0; i < delay.length; i++) {
        burstLp = 0.62 * burstLp + 0.38 * noise();
        delay[i] = burstLp;
    }
    const len = Math.floor(durSec * rate);
    const startIdx = Math.floor(startSec * rate);
    const pan = panOverride ?? Math.max(0.25, Math.min(0.75, 0.5 + (midi - 60) * 0.014));
    const gainL = Math.cos(pan * Math.PI * 0.5);
    const gainR = Math.sin(pan * Math.PI * 0.5);
    let ptr = 0;
    let prev = 0;
    let body = 0;
    for (let n = 0; n < len; n++) {
        const cur = delay[ptr];
        const next = delay[(ptr + 1) % delay.length];
        const interp = cur * (1 - frac) + next * frac;
        const filtered = damping * 0.5 * (interp + prev);
        prev = interp;
        delay[ptr] = filtered;
        ptr = (ptr + 1) % delay.length;

        // Subtle wooden resonance around ~110Hz feel
        body = 0.97 * body + 0.03 * cur;
        const env = n < rate * 0.008 ? n / (rate * 0.008) : n > len - rate * 0.15 ? (len - n) / (rate * 0.15) : 1;
        const v = (cur * 0.85 + body * 0.32) * amp * env;
        const idx = (startIdx + n) % frames;
        left[idx] += v * gainL;
        right[idx] += v * gainR;
    }
}

function makeWarmGuitarLoop(rate = 32000, seconds = 48) {
    const frames = rate * seconds;
    const left = new Float64Array(frames);
    const right = new Float64Array(frames);
    // Fresh airy acoustic fingerstyle (D major with Maj7 / add9 / bVII Cadd9 color, 6s/bar = 48s)
    // Dmaj7 -> Aadd9 -> Cadd9 -> Gmaj7 -> Em9 -> Bm7 -> Gmaj7 -> A6sus4
    const bars = [
        {bass: 50, arp: [[0.55, 57], [1.15, 61], [1.85, 66], [2.45, 69], [3.55, 61], [4.25, 66], [4.95, 69]], melody: [[1.15, 73, 0.16, 3.0], [3.55, 74, 0.15, 2.8]]},
        {bass: 45, arp: [[0.55, 57], [1.15, 64], [1.85, 69], [2.45, 71], [3.55, 64], [4.25, 69], [4.95, 71]], melody: [[1.85, 73, 0.16, 3.0], [4.25, 71, 0.14, 2.7]]},
        {bass: 48, arp: [[0.55, 55], [1.15, 62], [1.85, 64], [2.45, 67], [3.55, 62], [4.25, 64], [4.95, 67]], melody: [[1.15, 74, 0.16, 3.1], [3.55, 72, 0.15, 2.8]]},
        {bass: 43, arp: [[0.55, 55], [1.15, 59], [1.85, 66], [2.45, 67], [3.55, 59], [4.25, 66], [4.95, 67]], melody: [[1.85, 71, 0.16, 3.2], [4.25, 69, 0.14, 2.8]]},
        {bass: 40, arp: [[0.55, 55], [1.15, 59], [1.85, 66], [2.45, 67], [3.55, 62], [4.25, 66], [4.95, 67]], melody: [[1.15, 71, 0.15, 3.0], [3.55, 74, 0.15, 2.9]]},
        {bass: 47, arp: [[0.55, 54], [1.15, 62], [1.85, 66], [2.45, 69], [3.55, 62], [4.25, 66], [4.95, 69]], melody: [[1.85, 73, 0.15, 3.0], [4.25, 71, 0.14, 2.7]]},
        {bass: 43, arp: [[0.55, 55], [1.15, 62], [1.85, 66], [2.45, 67], [3.55, 62], [4.25, 66], [4.95, 67]], melody: [[1.15, 74, 0.16, 3.1], [3.55, 73, 0.15, 3.0]]},
        {bass: 45, arp: [[0.55, 57], [1.15, 62], [1.85, 64], [2.45, 66], [3.55, 62], [4.25, 64], [4.95, 69]], melody: [[1.85, 71, 0.16, 3.3], [4.25, 69, 0.14, 2.8]]},
    ];
    bars.forEach((bar, barIdx) => {
        const t0 = barIdx * 6.0;
        addKarplusGuitar(left, right, rate, frames, t0, bar.bass, 0.23, 4.2, 0.9975, 0.45);
        addKarplusGuitar(left, right, rate, frames, t0 + 3.0, bar.bass + 7, 0.15, 3.3, 0.9970, 0.53);
        for (const [stepSec, note] of bar.arp) {
            addKarplusGuitar(left, right, rate, frames, t0 + stepSec, note, 0.14, 3.1, 0.9968);
        }
        for (const [offset, note, amp, dur] of bar.melody) {
            addKarplusGuitar(left, right, rate, frames, t0 + offset, note, amp, dur, 0.9970);
        }
        // Gentle airy high bell harmonic on bar 2/6 downbeat
        if (barIdx === 1 || barIdx === 5) {
            addFeltVoice(left, right, rate, frames, t0 + 2.45, 81, 0.055, 2.6, [1, 0.12], 0.65);
        }
    });
    const [wetL, wetR] = applyCircularReverb(left, right, rate, frames, 0.95);
    return masterStereoLoop(wetL, wetR, rate, frames, {
        lpHz: 5600,
        targetRms: 0.075,
        comment: 'Credits: AUDIO-SOURCES.md; original warm-guitar loop by Lanmao Space',
    });
}

function addSlowBowVoice(left, right, rate, frames, startSec, midi, amp, durSec, pan = 0.5) {
    const baseFreq = midiToHz(midi);
    const len = Math.floor(durSec * rate);
    const startIdx = Math.floor(startSec * rate);
    const attackSamples = Math.max(1, Math.floor(Math.min(1.35, durSec * 0.38) * rate));
    const releaseSamples = Math.max(1, Math.floor(Math.min(1.55, durSec * 0.42) * rate));
    const gainL = Math.cos(pan * Math.PI * 0.5);
    const gainR = Math.sin(pan * Math.PI * 0.5);
    const detunes = [0.9972, 1.0, 1.0029];
    const partials = [1.0, 0.42, 0.20, 0.09, 0.04];
    let bowAir = 0;
    for (let n = 0; n < len; n++) {
        const t = n / rate;
        let env = 1;
        if (n < attackSamples) env = 0.5 - 0.5 * Math.cos(Math.PI * n / attackSamples);
        else if (n > len - releaseSamples) env = 0.5 - 0.5 * Math.cos(Math.PI * (len - n) / releaseSamples);

        const vibFade = Math.min(1, Math.max(0, (t - 0.55) / 0.9));
        const vibrato = 1 + 0.0024 * vibFade * Math.sin(2 * Math.PI * 5.0 * t);
        let sample = 0;
        for (let d = 0; d < detunes.length; d++) {
            const f = baseFreq * detunes[d] * vibrato;
            const phShift = d * 1.7;
            for (let k = 0; k < partials.length; k++) {
                sample += (partials[k] / detunes.length) * Math.sin(2 * Math.PI * f * (k + 1) * t + phShift);
            }
        }
        bowAir = 0.92 * bowAir + 0.08 * noise();
        const v = (sample * 0.24 + bowAir * 0.025) * amp * env;
        const idx = (startIdx + n) % frames;
        left[idx] += v * gainL;
        right[idx] += v * gainR;
    }
}

function makeSoftViolinLoop(rate = 32000, seconds = 48) {
    const frames = rate * seconds;
    const left = new Float64Array(frames);
    const right = new Float64Array(frames);
    // Serene hymn-like chamber progression (6s/bar = 48s)
    // Dmaj7 -> Bm9 -> Gmaj7 -> A6sus4 -> Em9 -> D/F# -> Gmaj7 -> A6
    const bars = [
        {cello: 38, viola: 57, violin: [[0.2, 66, 5.6], [3.2, 69, 3.0]]},
        {cello: 47, viola: 54, violin: [[0.2, 64, 3.2], [3.0, 62, 3.2]]},
        {cello: 43, viola: 55, violin: [[0.2, 66, 5.6]]},
        {cello: 45, viola: 57, violin: [[0.2, 64, 3.4], [3.4, 62, 2.8]]},
        {cello: 40, viola: 55, violin: [[0.2, 67, 3.4], [3.2, 66, 3.0]]},
        {cello: 42, viola: 57, violin: [[0.2, 64, 5.6]]},
        {cello: 43, viola: 59, violin: [[0.2, 66, 3.2], [3.2, 69, 3.0]]},
        {cello: 45, viola: 57, violin: [[0.2, 64, 5.8]]},
    ];
    bars.forEach((bar, barIdx) => {
        const t0 = barIdx * 6.0;
        addSlowBowVoice(left, right, rate, frames, t0, bar.cello, 0.42, 6.2, 0.38);
        addSlowBowVoice(left, right, rate, frames, t0 + 0.3, bar.viola, 0.25, 5.7, 0.56);
        for (const [offset, note, dur] of bar.violin) {
            addSlowBowVoice(left, right, rate, frames, t0 + offset, note, 0.34, dur, 0.62);
        }
    });
    const [wetL, wetR] = applyCircularReverb(left, right, rate, frames, 1.25);
    return masterStereoLoop(wetL, wetR, rate, frames, {
        lpHz: 4400,
        targetRms: 0.072,
        comment: 'Credits: AUDIO-SOURCES.md; original soft-violin loop by Lanmao Space',
    });
}

function makeStudyPianoLoop(rate = 32000, seconds = 48) {
    const frames = rate * seconds;
    const left = new Float64Array(frames);
    const right = new Float64Array(frames);
    // Clean minimalist acoustic piano (Fmaj9 -> Cadd9/E -> Dm9 -> Bbmaj7 -> Gm9 -> C6add9 -> Bbmaj7 -> Csus4, 6s/bar = 48s)
    const bars = [
        {bass: 41, arp: [53, 57, 60, 67], melody: [[0.75, 72, 0.21, 3.2], [3.75, 69, 0.18, 2.9]]},
        {bass: 40, arp: [52, 55, 60, 62], melody: [[1.5, 72, 0.20, 3.2], [4.5, 67, 0.17, 2.8]]},
        {bass: 38, arp: [50, 57, 60, 64], melody: [[0.75, 69, 0.21, 3.1], [3.0, 72, 0.19, 3.0]]},
        {bass: 46, arp: [53, 58, 62, 65], melody: [[1.5, 74, 0.21, 3.2], [4.5, 72, 0.18, 2.8]]},
        {bass: 43, arp: [50, 58, 62, 65], melody: [[0.75, 69, 0.20, 3.0], [3.75, 67, 0.18, 2.8]]},
        {bass: 48, arp: [55, 57, 62, 64], melody: [[1.5, 72, 0.20, 3.2], [4.5, 69, 0.17, 2.8]]},
        {bass: 46, arp: [53, 58, 62, 69], melody: [[0.75, 74, 0.21, 3.2], [3.0, 72, 0.19, 3.0]]},
        {bass: 48, arp: [55, 58, 60, 65], melody: [[1.5, 69, 0.20, 3.5], [4.5, 67, 0.17, 2.9]]},
    ];
    const feltPartials = [1, 0.24, 0.065, 0.018];
    bars.forEach((bar, barIdx) => {
        const t0 = barIdx * 6.0;
        addFeltVoice(left, right, rate, frames, t0, bar.bass, 0.21, 4.1, feltPartials, 0.44);
        addFeltVoice(left, right, rate, frames, t0 + 3.0, bar.bass + 12, 0.11, 3.2, feltPartials, 0.52);
        bar.arp.forEach((note, step) => {
            addFeltVoice(left, right, rate, frames, t0 + step * 0.75, note, 0.13, 3.1, feltPartials);
            if (step === 1 || step === 2) {
                addFeltVoice(left, right, rate, frames, t0 + 3.0 + step * 0.75, note, 0.095, 2.7, feltPartials);
            }
        });
        for (const [offset, note, amp, tau] of bar.melody) {
            addFeltVoice(left, right, rate, frames, t0 + offset, note, amp, tau, feltPartials);
        }
    });
    const [wetL, wetR] = applyCircularReverb(left, right, rate, frames, 1.05);
    return masterStereoLoop(wetL, wetR, rate, frames, {
        lpHz: 5400,
        targetRms: 0.074,
        comment: 'Credits: AUDIO-SOURCES.md; original study-piano loop by Lanmao Space',
    });
}

const allIds = ['campfire', 'night-train', 'soft-fan', 'pink-noise', 'summer-coast', 'warm-guitar', 'soft-violin', 'study-piano'];
const targetIds = onlySet ? allIds.filter(id => onlySet.has(id)) : allIds;
if (!targetIds.length) throw Error(`Unknown soundscape id: ${onlyId}`);

const generators = {
    'summer-coast': makeSummerCoastLoop,
    'warm-guitar': makeWarmGuitarLoop,
    'soft-violin': makeSoftViolinLoop,
    'study-piano': makeStudyPianoLoop,
};

for (const id of targetIds) {
    const spec = generators[id] ? generators[id]() : makeStandardLoop(id);
    const file = new URL(id + '.mp3', dir);
    const encodeArgs = [
        '-y', '-f', 'f32le', '-ar', String(spec.rate), '-ac', String(spec.channels), '-i', 'pipe:0',
        '-c:a', 'libmp3lame', '-b:a', spec.bitrate, '-write_xing', '1',
    ];
    if (spec.comment) encodeArgs.push('-metadata', `comment=${spec.comment}`);
    encodeArgs.push(fileURLToPath(file));

    runFfmpeg(ff, encodeArgs, Buffer.from(spec.samples.buffer));
    const pcm = runFfmpeg(ff, ['-i', fileURLToPath(file), '-f', 'f32le', '-ac', String(spec.channels), '-ar', String(spec.rate), 'pipe:1']);
    const decoded = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    let peak = 0, sum = 0;
    for (const v of decoded) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
    const frames = decoded.length / spec.channels;
    let seamDelta = 0;
    for (let c = 0; c < spec.channels; c++) {
        seamDelta = Math.max(seamDelta, Math.abs(decoded[c] - decoded[(frames - 1) * spec.channels + c]));
    }
    const data = readFileSync(file);
    if (data.length >= 600000) throw Error(`${id}.mp3 exceeds 600 KB limit: ${data.length}`);
    if (frames / spec.rate < 40) throw Error(`${id}.mp3 shorter than 40s: ${frames / spec.rate}`);
    if (peak >= 0.85) throw Error(`${id}.mp3 peak too high: ${peak}`);

    const entry = {
        id,
        file: 'audio/' + id + '.mp3',
        bytes: data.length,
        seconds: frames / spec.rate,
        sampleRate: spec.rate,
        channels: spec.channels,
        peak: Number(peak.toFixed(6)),
        rms: Number(Math.sqrt(sum / decoded.length).toFixed(6)),
        seamDelta: Number(seamDelta.toFixed(6)),
        sha256: createHash('sha256').update(data).digest('hex'),
    };
    const index = manifest.findIndex(row => row.id === id);
    if (index < 0) manifest.push(entry); else manifest[index] = entry;
    console.log('Generated:', JSON.stringify(entry));
}
writeFileSync(new URL('manifest.json', dir), JSON.stringify(manifest, null, 2) + '\n');
