import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseYouTubeId } from '../../src/shared/youtube.ts';

const id = 'M7lc1UVf-VE';

test('accepts the usual link forms', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${id}`,
    `http://youtube.com/watch?list=x&v=${id}&t=10`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `  youtu.be/${id}  `,
    `www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
  ]) {
    assert.equal(parseYouTubeId(url), id, url);
  }
});

test('refuses everything else', () => {
  for (const url of [
    '', id, 'not a link', 'https://',
    `https://example.com/watch?v=${id}`,
    `https://youtube.com.evil.test/watch?v=${id}`,
    `https://youtube.com@evil.test/watch?v=${id}`,
    `ftp://youtu.be/${id}`,
    `javascript://youtu.be/${id}`,
    'https://youtu.be/short',
    `https://youtu.be/${id}x`,
    'https://youtu.be/abc%20defghi',
    'https://www.youtube.com/watch',
    `https://www.youtube.com/channel/${id}`,
  ]) {
    assert.equal(parseYouTubeId(url), null, url);
  }
});
