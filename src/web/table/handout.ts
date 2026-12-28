/** The handout at the table: black over the whole map, flat to the screen, clear of the video. */
import type { Size } from '../../shared/camera.ts';
import { pictureBox, textPlaces } from '../../shared/handout-box.ts';
import type { Box } from '../../shared/handout-box.ts';
import type { ScreenCorner, TableHandout, TableStatus } from '../../shared/protocol.ts';
import { wait } from '../common/board.ts';
import { fitText } from '../common/fit-text.ts';
import { qrPicture, qrSide } from '../common/qr-picture.ts';

const RETRY_MS = 3000;
/** Where the middles of the two codes are, across the screen. */
const CODE_AT = [0.2, 0.8] as const;
/** Between a code and the words. */
const CODE_GAP = 24;
/**
 * The second and third lines on a screen 1080 px high. A projector's picture is the same size on the
 * table at any resolution, so the words scale with the screen's height.
 */
const CODE_WORDS_PX = 40;
const CODE_WORDS = ['Scan to play', 'Use your phone\'s camera. Same Wi-Fi as the DM.'] as const;
const NO_SHADE = 'Hold your phone to one side, so it does not shade the code.';

export interface HandoutLayer {
  /**
   * `corner`: where the video is. `canShow`: false during fit and the load test. `bothSides`: words are there
   * twice, for both long sides of the table.
   */
  update(handout: TableHandout | null, corner: ScreenCorner | null, canShow: boolean, bothSides: boolean): void;
  status(): TableStatus['handout'];
  /** It covers the map now. */
  isUp(): boolean;
}

type TextHandout = Extract<TableHandout, { kind: 'text' }>;
type CodeHandout = Extract<TableHandout, { kind: 'code' }>;
type PictureHandout = Extract<TableHandout, { kind: 'picture' }>;
/** What is on the layer, or goes there when it can be shown. */
type Content = TextHandout | CodeHandout | (PictureHandout & { image: HTMLImageElement });

interface Loading { handout: PictureHandout; stop: AbortController; failed: boolean }

function lay(element: HTMLElement, { left, top, w, h }: Box): void {
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${w}px`;
  element.style.height = `${h}px`;
}

/** `onChange`: a picture has arrived or failed. */
export function createHandoutLayer(host: HTMLElement, onChange: () => void): HandoutLayer {
  let wanted: string | null = null;
  let content: Content | null = null;
  /** The old content stays until this has loaded. */
  let loading: Loading | null = null;
  let isShowing = false;
  let painted = '';

  function setContent(next: Content | null): void {
    if (content?.kind === 'picture') URL.revokeObjectURL(content.image.src);
    content = next;
    painted = '';
    if (!next) host.replaceChildren();
  }

  function cancel(): void {
    loading?.stop.abort();
    loading = null;
  }

  async function load(job: Loading): Promise<void> {
    const { signal } = job.stop;
    const fail = (): void => {
      if (job.failed) return;
      job.failed = true;
      onChange();
    };
    while (!signal.aborted) {
      const image = document.createElement('img');
      try {
        const response = await fetch(`/handout/${job.handout.id}`, { signal, cache: 'no-store' });
        // The address is dead, and will stay so.
        if (response.status === 404) return fail();
        if (!response.ok) throw new Error(`Handout: ${response.status}`);
        image.src = URL.createObjectURL(await response.blob());
        image.alt = 'Handout';
        await image.decode();
        if (!signal.aborted) {
          loading = null;
          setContent({ ...job.handout, image });
          onChange();
          return;
        }
      } catch {
        if (!signal.aborted) fail();
      }
      URL.revokeObjectURL(image.src);
      await wait(RETRY_MS, signal);
    }
  }

  function paintPicture(shown: Extract<Content, { kind: 'picture' }>, screen: Size, corner: ScreenCorner | null): void {
    const { image, turn } = shown;
    const box = pictureBox(screen, shown, turn, corner);
    // The box is for the picture as it lies; the element is turned about its own middle.
    const quarter = turn === 90 || turn === 270;
    const [w, h] = quarter ? [box.h, box.w] : [box.w, box.h];
    lay(image, { left: box.left + (box.w - w) / 2, top: box.top + (box.h - h) / 2, w, h });
    image.style.transform = `rotate(${turn}deg)`;
    host.replaceChildren(image);
  }

  /** The layer must not be hidden: it is measured. */
  function paintText({ text }: TextHandout, screen: Size, corner: ScreenCorner | null, bothSides: boolean): void {
    const places = textPlaces(screen, corner, bothSides);
    const size = fitText(host, text, places[0].box);
    host.replaceChildren(...places.map(({ box, isTurned }) => {
      const block = document.createElement('div');
      block.className = isTurned ? 'handout-text turned' : 'handout-text';
      lay(block, box);
      const words = document.createElement('p');
      words.dir = 'auto';
      words.style.fontSize = `${size}px`;
      words.textContent = text;
      block.append(words);
      return block;
    }));
  }

  /**
   * Two codes, so that one is near every seat and one still works if the other is in glare, and the words
   * between them: twice, the upper ones turned, or once. A code scans from any side, so neither is turned.
   */
  function paintCode({ code }: CodeHandout, screen: Size, bothSides: boolean): void {
    const dpr = window.devicePixelRatio;
    const side = qrSide(code, screen.h / 3, dpr);
    const onPixel = (n: number): number => Math.round(n * dpr) / dpr;
    const codes = CODE_AT.map((at) => {
      const picture = qrPicture(code, 'Code for phones to join');
      picture.classList.add('handout-code');
      Object.assign(picture.style, {
        left: `${onPixel(screen.w * at - side / 2)}px`, top: `${onPixel((screen.h - side) / 2)}px`,
        width: `${side}px`, height: `${side}px`,
      });
      return picture;
    });
    const left = screen.w * CODE_AT[0] + side / 2 + CODE_GAP;
    const width = screen.w * CODE_AT[1] - side / 2 - CODE_GAP - left;
    const half = screen.h / 2;
    const blocks = bothSides
      ? [{ name: 'handout-text code-words turned', top: 0, h: half }, { name: 'handout-text code-words', top: half, h: half }]
      : [{ name: 'handout-text code-words', top: 0, h: screen.h }];
    // Nobody leans over a screen that stands or hangs, so nobody shades the code.
    const lines = bothSides ? [...CODE_WORDS, NO_SHADE] : CODE_WORDS;
    const words = blocks.map(({ name, top, h }) => {
      const block = document.createElement('div');
      block.className = name;
      lay(block, { left, top, w: width, h });
      block.style.fontSize = `${(CODE_WORDS_PX * screen.h) / 1080}px`;
      block.append(...lines.map((text) => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
      }));
      return block;
    });
    host.replaceChildren(...codes, ...words);
  }

  /** Changes with what is to be seen. */
  function lookOf(shown: Content): string | number {
    switch (shown.kind) {
      case 'text': return shown.text;
      case 'code': return shown.code.modules;
      case 'picture': return shown.turn;
    }
  }

  function paint(corner: ScreenCorner | null, bothSides: boolean): void {
    host.hidden = !isShowing;
    if (!content || !isShowing) return;
    const screen = { w: window.innerWidth, h: window.innerHeight };
    const key = JSON.stringify([content.id, lookOf(content), corner, screen, window.devicePixelRatio, bothSides]);
    if (key === painted) return;
    painted = key;
    if (content.kind === 'text') paintText(content, screen, corner, bothSides);
    else if (content.kind === 'code') paintCode(content, screen, bothSides);
    else paintPicture(content, screen, corner);
  }

  return {
    update(handout, corner, canShow, bothSides) {
      wanted = handout?.id ?? null;
      if (!handout) {
        cancel();
        setContent(null);
      } else if (handout.kind !== 'picture') {
        cancel();
        if (content?.kind === 'picture') setContent(handout);
        else content = handout;
      } else if (content?.kind === 'picture' && content.id === handout.id) {
        cancel();
        content = { ...handout, image: content.image };
      } else if (loading?.handout.id === handout.id) {
        loading.handout = handout; // turned before it arrived
      } else {
        cancel();
        loading = { handout, stop: new AbortController(), failed: false };
        load(loading).catch((error: unknown) => console.error(error));
      }
      isShowing = canShow && content !== null;
      paint(corner, bothSides);
    },
    status() {
      if (wanted === null) return null;
      const state = isShowing && content?.id === wanted ? 'shown' : loading?.failed ? 'failed' : 'loading';
      return { id: wanted, state };
    },
    isUp: () => isShowing,
  };
}
