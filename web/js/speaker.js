const ATTACK = 0.008;
/** So schnell klingt ein Ton am Ende aus, in Sekunden */
const RELEASE = 0.07;
/** Darauf wird jeder Ton gebracht (Effektivwert). Die Aufnahmen sind sehr leise und je Ton verschieden laut. */
const LOUDNESS = 0.16;
/** Einzelne Spitzen bleiben darunter */
const MAX_PEAK = 0.9;
/** Mehr wird nicht verstärkt, sonst hört man Rauschen */
const MAX_BOOST = 30;

/** @type {WeakMap<AudioBuffer, number>} */
const boosts = new WeakMap();

/**
 * Wie stark ein Ton verstärkt werden muss. Gemessen wird an der lautesten Stelle, bei Klavier und Gitarre also am Anschlag.
 * @param {AudioBuffer} buffer
 */
function boostOf(buffer){
    if(boosts.has(buffer)) return boosts.get(buffer);
    const samples = buffer.getChannelData(0);
    const size = Math.round(buffer.sampleRate*0.05);
    const length = Math.min(samples.length, buffer.sampleRate*2);
    let peak = 0;
    let loudest = 0;
    for(let from = 0; from < length; from += size){
        const to = Math.min(from + size, length);
        let sum = 0;
        for(let index = from; index < to; index++){
            const value = Math.abs(samples[index]);
            sum += value*value;
            if(value > peak) peak = value;
        }
        loudest = Math.max(loudest, sum/size);
    }
    const boost = loudest > 0 ? Math.min(LOUDNESS/Math.sqrt(loudest), MAX_PEAK/peak, MAX_BOOST) : 1;
    boosts.set(buffer, boost);
    return boost;
}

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
        // Deshalb werden laute Stellen heruntergeregelt und einzelne Spitzen abgerundet.
        this.input = context.createGain();
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -8;
        limiter.knee.value = 6;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.2;
        // Bis 0.7 unverändert, darüber immer flacher bis knapp unter 1
        const round = context.createWaveShaper();
        round.curve = Float32Array.from({length:2049}, (_, index) => {
            const value = index/1024 - 1;
            const size = Math.abs(value);
            return size <= 0.7 ? value : Math.sign(value)*(0.7 + 0.28*Math.tanh((size - 0.7)/0.28));
        });
        this.input.connect(limiter).connect(round).connect(context.destination);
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
        gain.gain.linearRampToValueAtTime(boostOf(buffer), start + ATTACK);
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
