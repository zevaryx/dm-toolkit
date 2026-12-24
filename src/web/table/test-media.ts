/** The load test's generated picture and sound. No files to download. */
const WIDTH = 4096;
const HEIGHT = 2304;
const TILE = 128;

/** A large, detailed map as a JPEG blob URL. The caller revokes it. */
export async function testMapUrl(): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('No 2D canvas');
  for (let y = 0; y < HEIGHT; y += TILE) {
    for (let x = 0; x < WIDTH; x += TILE) {
      const n = (x * 7 + y * 13) / TILE;
      g.fillStyle = `hsl(${(n * 23) % 360} 30% ${32 + (n % 5) * 5}%)`;
      g.fillRect(x, y, TILE, TILE);
      g.fillStyle = 'rgb(255 255 255 / .18)';
      for (let i = 0; i < 24; i++) g.fillRect(x + ((i * 53) % TILE), y + ((i * 31 + n) % TILE), 6, 6);
      g.strokeStyle = '#111';
      g.lineWidth = 4;
      g.strokeRect(x, y, TILE, TILE);
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  canvas.width = canvas.height = 0; // frees the memory at once
  if (!blob) throw new Error('Could not make the test map');
  return URL.createObjectURL(blob);
}

/** A quiet pulsing tone, so that a stutter can be heard. Returns a function that stops it. */
export function playTone(audio: AudioContext): () => void {
  const tone = audio.createOscillator();
  tone.frequency.value = 330;
  const volume = audio.createGain();
  volume.gain.value = 0.03;
  const pulse = audio.createOscillator();
  pulse.frequency.value = 2;
  const depth = audio.createGain();
  depth.gain.value = 0.02;
  pulse.connect(depth).connect(volume.gain);
  tone.connect(volume).connect(audio.destination);
  tone.start();
  pulse.start();
  return () => {
    tone.stop();
    pulse.stop();
    volume.disconnect();
  };
}
