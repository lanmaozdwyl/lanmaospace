// A page announces playback only while it owns an active sound.
export function connectAmbientSession(stop, showRemote, channel = new BroadcastChannel('lanmao-sound-v1')) {
    const tab = crypto.randomUUID();
    let own = null;
    let remote = null;
    let clock = 0;
    function show(value) {
        remote = value;
        showRemote(value);
    }
    function newer(a, b) {
        return !b || a.time > b.time || (a.time === b.time && a.tab >= b.tab);
    }
    function send(type, value) { channel.postMessage({type, value}); }
    function release() {
        if (own) send('end', own);
        own = null;
    }
    channel.onmessage = ({data: {type, value}}) => {
        if (type === 'query') { if (own) send('active', own); return; }
        clock = Math.max(clock, value.time);
        if (type === 'active' && newer(value, own) && newer(value, remote)) {
            if (own) { release(); stop(); }
            show(value);
        } else if (type === 'pause' && own?.tab === value.tab && own.time === value.time) {
            release(); stop();
        } else if (type === 'end' && remote?.tab === value.tab && remote.time === value.time) show(null);
    };
    send('query');
    return {
        active(label) {
            if (!own) {
                clock = Math.max(Date.now(), clock + 1);
                own = {tab, time: clock, label};
                show(null);
            }
            own.label = label;
            send('active', own);
        },
        release,
        refresh() { show(null); send('query'); },
        pauseRemote() { if (remote) send('pause', remote); },
        hasRemote() { return Boolean(remote); }
    };
}
