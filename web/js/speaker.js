const ATTACK = 0.008;
/** So schnell klingt ein Ton am Ende aus, in Sekunden */
const RELEASE = 0.07;
const LEVEL = 0.8;

/**
 * Spielt Töne zu einem festen Zeitpunkt auf der Uhr vom Audiosystem. Damit kommen sie auch dann pünktlich,
 * wenn der Browser gerade mit Zeichnen beschäftigt ist.
 */
export class Speaker{
    #context;
    /** @type {Map<AudioBufferSourceNode, {gain:GainNode, at:number}>} */
    #tones = new Map();

    /** @param {AudioContext} context */
    constructor(context){
        this.#context = context;
        // Viele Stimmen zusammen wären lauter, als das Gerät ausgeben kann, und das knistert.
        // Deshalb etwas Luft nach oben, und Spitzen werden abgefangen.
        this.input = context.createGain();
        this.input.gain.value = 0.5;
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -12;
        limiter.knee.value = 6;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.2;
        const end = context.createGain();
        end.gain.value = 0.7;
        this.input.connect(limiter).connect(end).connect(context.destination);
    }

    /**
     * @param {AudioBuffer} buffer
     * @param {{at?:number, seconds:number, cents?:number, output?:AudioNode}} param1 at = Zeitpunkt auf der Audio-Uhr, output = Regler der Stimme
     */
    play(buffer, {at=0, seconds, cents=0, output=this.input}){
        const start = Math.max(at, this.#context.currentTime);
        const end = start + Math.max(seconds, ATTACK*2);
        const source = this.#context.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = 2**(cents/1200);
        const gain = this.#context.createGain();
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(LEVEL, start + ATTACK);
        gain.gain.setTargetAtTime(0, end, RELEASE);
        source.connect(gain).connect(output);
        source.start(start);
        source.stop(end + RELEASE*8);
        this.#tones.set(source, {gain, at:start});
        source.addEventListener("ended", () => {
            gain.disconnect();
            this.#tones.delete(source);
        });
    }

    /** Verwirft, was erst noch käme */
    dropPlanned(){
        const now = this.#context.currentTime;
        for(const [source, {at}] of this.#tones) if(at > now) source.stop();
    }

    /** Lässt alles ausklingen, was gerade zu hören ist, und verwirft, was erst noch käme */
    silence(){
        this.dropPlanned();
        const now = this.#context.currentTime;
        for(const [source, {gain, at}] of this.#tones){
            if(at > now) continue;
            gain.gain.cancelScheduledValues(now);
            gain.gain.setTargetAtTime(0, now, RELEASE);
            source.stop(now + RELEASE*8);
        }
    }
}
