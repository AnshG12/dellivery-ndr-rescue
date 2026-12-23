class VoiceCapture extends AudioWorkletProcessor {
  #samples = new Float32Array(1024);
  #length = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.#samples[this.#length++] = sample;
      if (this.#length === this.#samples.length) {
        this.port.postMessage(this.#samples, [this.#samples.buffer]);
        this.#samples = new Float32Array(1024);
        this.#length = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
