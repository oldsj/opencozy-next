import { describe, expect, it } from 'vitest';

import { domainsFromText } from './screen-time-logic';

describe('domainsFromText', () => {
  it('splits on lines, commas and spaces', () => {
    expect(domainsFromText('games.example.test\n\n  puzzles.example.test, blocks.example.test ')).toEqual([
      'games.example.test',
      'puzzles.example.test',
      'blocks.example.test',
    ]);
  });
});
