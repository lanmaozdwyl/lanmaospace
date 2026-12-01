import {AmbientPlayer} from './ambient.mjs?v=20261130';
import {sceneLayers} from './ambient-scenes.mjs';

export class ReaderScene {
    constructor({createContext, onState}) {
        this.onState = onState;
        this.current = 'stream';
        this.volume = .4;
        this.state = 'paused';
        this.players = Array.from({length: 3}, () => new AmbientPlayer({
            createContext: () => this.context ??= createContext(),
            onState: ({state, message}) => {
                if (this.state !== 'loading' && this.state !== 'playing') return;
                if (state === 'error' || state === 'paused') this.stop(state, message);
                else if (this.players.every(p => p.state === 'playing')) this.notify('playing');
            }
        }));
    }
    notify(state, message) {
        this.state = state;
        this.onState({state, message, id: this.current});
    }
    setVolume(volume) {
        this.volume = volume;
        const weights = [100, ...sceneLayers[this.current].map(([, level]) => level)];
        const total = weights.reduce((a,b) => a+b);
        this.players.forEach((p,i) => p.setVolume(volume * weights[i] / total));
    }
    play(id) {
        this.stop('paused');
        this.current = id;
        this.setVolume(this.volume);
        this.notify('loading');
        const tracks = [id, ...sceneLayers[id].map(([track]) => track)];
        for (const [i, track] of tracks.entries()) {
            if (this.state === 'error') break;
            this.players[i].play(track);
        }
    }
    stop(state, message, immediate = false) {
        this.state = state;
        for (const p of this.players) {
            if (immediate) p.dispose();
            else p.pause();
        }
        this.notify(state, message);
    }
    pause() { this.stop('paused'); }
    dispose() { this.stop('paused', '', true); }
}
