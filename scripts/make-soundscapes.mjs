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
        stereo[i * 2] = 0.55 * Math.tanh((mixL[i] * scale) / 0.55);
        stereo[i * 2 + 1] = 0.55 * Math.tanh((mixR[i] * scale) / 0.55);
    }
    return {
        samples: stereo,
        channels: 2,
        rate,
        bitrate: '96k',
        comment: 'Credits: AUDIO-SOURCES.md; original summer-coast loop by Lanmao Space',
    };
}

const allIds = ['campfire', 'night-train', 'soft-fan', 'pink-noise', 'summer-coast'];
const targetIds = onlyId ? allIds.filter(id => id === onlyId) : allIds;
if (!targetIds.length) throw Error(`Unknown soundscape id: ${onlyId}`);

for (const id of targetIds) {
    const spec = id === 'summer-coast' ? makeSummerCoastLoop() : makeStandardLoop(id);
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
