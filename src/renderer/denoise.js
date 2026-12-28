// Сильное шумоподавление: RNNoise (rnnoise/rnnoise.wasm) отделяет голос от клавиатуры, вентилятора и прочего.
// Он работает кадрами по 10 мс, а звук приходит кусками по 128 отсчётов, поэтому нужны две очереди.
const FRAME = 480;
const DELAY = 448; // наименьший запас, при котором выход не пустеет
const RING = FRAME * 4;

registerProcessor('denoise', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { module } }) {
    super();
    const x = new WebAssembly.Instance(module, {
      env: { emscripten_resize_heap: () => 0, __assert_fail: () => { throw new Error('rnnoise'); } }, // памяти хватает с начала
      wasi_snapshot_preview1: { fd_write: () => 0 },
    }).exports;
    x.__wasm_call_ctors();
    x.emscripten_stack_init();
    this.x = x;
    this.state = x.rnnoise_create(0);
    this.ptr = x.malloc(FRAME * 4);
    this.frame = new Float32Array(x.memory.buffer, this.ptr, FRAME);
    this.filled = this.read = 0;
    this.ring = new Float32Array(RING);
    this.write = DELAY;
  }

  process([input], [output]) {
    const x = input[0], y = output[0];
    for (let i = 0; i < y.length; i++) {
      // RNNoise ждёт размах 16-битного звука. Неслышимая добавка нужна на полной тишине: без неё числа вырождаются и счёт в 7 раз дольше.
      this.frame[this.filled++] = (x ? x[i] * 32768 : 0) + (Math.random() - 0.5) * 3e-5;
      if (this.filled === FRAME) {
        this.x.rnnoise_process_frame(this.state, this.ptr, this.ptr);
        for (const v of this.frame) { this.ring[this.write] = v / 32768; this.write = (this.write + 1) % RING; }
        this.filled = 0;
      }
    }
    for (let i = 0; i < y.length; i++) { y[i] = this.ring[this.read]; this.read = (this.read + 1) % RING; }
    return true;
  }
});
