// Generate the four original synthetic loops. Usage: node scripts/make-soundscapes.mjs path/to/ffmpeg
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const dir = new URL('../audio/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir)));
const rate = 32000, seconds = 44, frames = rate * seconds;
let seed = 16842;
function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
}
for (const id of ['campfire', 'night-train', 'soft-fan', 'pink-noise']) {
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
        samples[i] = .55 * Math.tanh(value / .55) * Math.min(1, i / 320, (frames-1-i) / 320);
    }
    const file = new URL(id + '.mp3', dir);
    const ff = process.argv[2] || 'ffmpeg';
    function run(args, input) {
        const result = spawnSync(ff, ['-v','error', ...args], {input, maxBuffer: 16e6});
        if (result.status !== 0) throw Error(result.error || result.stderr.toString());
        return result.stdout;
    }
    run(['-y','-f','f32le','-ar',String(rate),'-ac','1','-i','pipe:0','-c:a','libmp3lame','-b:a','64k',fileURLToPath(file)], Buffer.from(samples.buffer));
    const pcm = run(['-i',fileURLToPath(file),'-f','f32le','pipe:1']);
    const decoded = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength/4);
    let peak=0, sum=0;
    for (const v of decoded) { peak=Math.max(peak,Math.abs(v)); sum+=v*v; }
    const data=readFileSync(file);
    const entry={id,file:'audio/'+id+'.mp3',bytes:data.length,seconds:decoded.length/rate,sampleRate:rate,channels:1,peak,rms:Math.sqrt(sum/decoded.length),seamDelta:Math.abs(decoded[0]-decoded.at(-1)),sha256:createHash('sha256').update(data).digest('hex')};
    const index=manifest.findIndex(row=>row.id===id);
    if(index<0) manifest.push(entry); else manifest[index]=entry;
}
writeFileSync(new URL('manifest.json',dir), JSON.stringify(manifest,null,2)+'\n');
