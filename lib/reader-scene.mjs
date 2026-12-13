import {AmbientPlayer, LOCAL_AMBIENT_ID} from './ambient.mjs?v=20261209c';
import {sceneLayers} from './ambient-scenes.mjs?v=20261209c';

export class ReaderScene {
    constructor({createContext, onState}) {
        this.onState = onState;
        this.current = 'stream';
        this.volume = .4;
        this.state = 'paused';
        this.players = Array.from({length: 3}, (_, index) => new AmbientPlayer({
            createContext: () => this.context ??= createContext(),
            onState: ({state, message}) => {
                if (this.state !== 'loading' && this.state !== 'playing') return;
                const isSingleTrack = this.current === LOCAL_AMBIENT_ID || !Object.hasOwn(sceneLayers, this.current);
                if (isSingleTrack) {
                    if (index !== 0) return;
                    if (state === 'error' || state === 'paused') this.stop(state, message);
                    else if (state === 'playing') this.notify('playing');
                    return;
                }
                if (state === 'error' || state === 'paused') this.stop(state, message);
                else if (this.players.every(p => p.state === 'playing')) this.notify('playing');
            }
        }));
    }
    // A reader-first shell can later open the full mixer. Reuse all three audio players,
    // including the current track and its decoded buffer, without restarting playback.
    connectMixer(panel, attachMixer, playMain, onMixChange) {
        if (this.mixer) return this.mixer;
        const [main, ...companions] = this.players;
        main.current = this.current;
        main.onState = ({id, state, message}) => {
            this.current = id;
            this.mixer.sync();
            this.notify(state, message);
        };
        this.mixer = attachMixer(panel, main, playMain, companions);
        this.mixer.setVolume(this.volume);
        if (!this.mixer.applyScene(this.current, false)) this.mixer.sync();
        main.onMixChange = onMixChange;
        if (this.state !== main.state) this.notify(main.state);
        return this.mixer;
    }
    select(id) {
        this.current = id;
        if (this.mixer) this.mixer.applyScene(id, false);
    }
    get localName() { return this.players[0].localName; }
    get hasLocal() { return Boolean(this.players[0].localTrack); }
    get activeCloudId() { return this.players[0].activeCloudId; }
    notify(state, message) {
        this.state = state;
        this.onState({
            state,
            message,
            id: this.current,
            title: this.current === LOCAL_AMBIENT_ID ? (this.localName || '本地音频') : undefined,
            cloudId: this.current === LOCAL_AMBIENT_ID ? this.activeCloudId : null,
        });
    }
    setVolume(volume) {
        this.volume = volume;
        if (this.mixer) return this.mixer.setVolume(volume);
        if (this.current === LOCAL_AMBIENT_ID || !Object.hasOwn(sceneLayers, this.current)) {
            this.players[0].setVolume(volume);
            return;
        }
        const weights = [100, ...sceneLayers[this.current].map(([, level]) => level)];
        const total = weights.reduce((a,b) => a+b);
        this.players.forEach((p,i) => p.setVolume(volume * weights[i] / total));
    }
    play(id) {
        if (this.mixer) return this.players[0].play(id);
        this.stop('paused');
        if (id === LOCAL_AMBIENT_ID) {
            this.current = LOCAL_AMBIENT_ID;
            this.setVolume(this.volume);
            if (!this.hasLocal) {
                this.notify('paused', '请先选择本地音频文件');
                return;
            }
            this.notify('loading', '正在准备本地音频…');
            this.players[0].play(LOCAL_AMBIENT_ID);
            return;
        }
        this.current = id;
        this.setVolume(this.volume);
        this.notify('loading');
        if (!Object.hasOwn(sceneLayers, id)) {
            this.players[0].play(id);
            return;
        }
        const tracks = [id, ...sceneLayers[id].map(([track]) => track)];
        for (const [i, track] of tracks.entries()) {
            if (this.state === 'error') break;
            this.players[i].play(track);
        }
    }
    playFile(file) {
        if (this.mixer) return this.players[0].playFile(file);
        this.stop('paused');
        this.current = LOCAL_AMBIENT_ID;
        this.setVolume(this.volume);
        this.notify('loading', '正在读取本地音频…');
        return this.players[0].playFile(file);
    }
    playCloudTrack(track, loadArrayBuffer) {
        if (this.mixer) return this.players[0].playCloudTrack(track, loadArrayBuffer);
        this.stop('paused');
        this.current = LOCAL_AMBIENT_ID;
        this.setVolume(this.volume);
        this.notify('loading', '正在加载云端音频…');
        return this.players[0].playCloudTrack(track, loadArrayBuffer);
    }
    clearLocal() {
        if (this.mixer) return this.players[0].clearLocal();
        this.players[0].clearLocal();
        this.current = 'stream';
        this.notify('paused', '已移除本地音频');
    }
    stop(state, message, immediate = false) {
        this.state = state;
        for (const p of this.players) {
            if (immediate) p.dispose();
            else p.pause();
        }
        this.notify(state, message);
    }
    pause() {
        if (this.mixer) return this.players[0].pause();
        this.stop('paused');
    }
    dispose() {
        if (this.mixer) {
            this.players[0].dispose();
            this.mixer.dispose();
        } else this.stop('paused', '', true);
    }
}
