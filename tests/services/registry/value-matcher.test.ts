/**
 * @fileoverview Cost and edge cases for registry value matching.
 * @module tests/services/registry/value-matcher.test
 */

import { describe, expect, it } from 'vitest';
import { valueMatcher } from '@/services/registry/value-matcher.js';

describe('value matcher column context', () => {
  it('retains prefixed hex cells alongside established bare hex cells', () => {
    const match = valueMatcher('0xC021', 'bare-hex');
    expect(match('c021')).toBe(true);
    expect(match('0xc021')).toBe(true);
    expect(match('0xc000-0xc100')).toBe(true);
  });

  it.each(['003a', '0041', '0060', 'u+0041', '0x41', 'U+000041'])(
    'distinguishes Unicode containment from exact equality for %s',
    (point) => {
      expect(valueMatcher(point, 'unicode')('003A-0060')).toBe(true);
      expect(valueMatcher(point, 'unicode', false)('003A-0060')).toBe(false);
    },
  );

  it.each(['183', '0000183', 'U+018G', '-0', '0x00B7'])(
    'never compares %s as decimal in a Unicode column',
    (point) => {
      expect(valueMatcher(point, 'unicode')('0183')).toBe(false);
    },
  );

  it('preserves literal ranges and bare digit behavior outside Unicode', () => {
    expect(valueMatcher('003a-0060', 'unicode', false)('003A-0060')).toBe(true);
    expect(valueMatcher('0041', 'bare-hex')('003A-0060')).toBe(false);
    expect(valueMatcher('U+0041')('65')).toBe(false);
    expect(valueMatcher('0x0041')('65')).toBe(true);
  });
});

describe('value matcher scanner timing', () => {
  const shapes = [
    { name: 'digits', size: 320_000, make: (n: number) => '9'.repeat(n) },
    { name: 'openers', size: 80_000, make: (n: number) => '{'.repeat(n) },
    {
      name: 'nested openers',
      size: 80_000,
      make: (n: number) => `${'{0x'.repeat(Math.floor(n / 4))}${'}'.repeat(Math.floor(n / 4))}`,
    },
    {
      name: 'overlapping prefixes',
      size: 80_000,
      make: (n: number) => '0x0'.repeat(Math.ceil(n / 3)).slice(0, n),
    },
    {
      name: 'terminal line break',
      size: 80_000,
      make: (n: number) => `${'0x x'.repeat(n / 4)}\ny`,
    },
    { name: 'line breaks throughout', size: 80_000, make: (n: number) => '  \r\n'.repeat(n / 4) },
  ];
  it.each(shapes)('bounds $name matching CPU', ({ name, size, make }) => {
    const match = valueMatcher('-5');
    const matchHex = valueMatcher('0x0050');
    let first = 0;
    let last = 0;
    for (let n = 5_000; n <= size; n *= 2) {
      const cell = make(n);
      match(cell);
      const start = process.threadCpuUsage();
      for (let repeat = 0; repeat < 10; repeat++) {
        expect(match(cell)).toBe(false);
        expect(matchHex(cell)).toBe(false);
      }
      const cpu = process.threadCpuUsage(start);
      last = cpu.user + cpu.system;
      expect(last).toBeLessThan(500_000);
      if (n === 5_000) first = last;
    }
    if (name === 'digits') expect(last / Math.max(first, 1)).toBeLessThan(256);
  });

  it('bounds signed range and hexadecimal endpoint scans', () => {
    for (let n = 5_000; n <= 320_000; n *= 2) {
      const decimal = `-${'9'.repeat(n)} to -1`;
      const hexadecimal = `0x1-0x${'f'.repeat(n)}`;
      const matchDecimal = valueMatcher('-5');
      const matchHex = valueMatcher('0x05');
      const start = process.threadCpuUsage();
      expect(matchDecimal(decimal)).toBe(true);
      expect(matchHex(hexadecimal)).toBe(true);
      const cpu = process.threadCpuUsage(start);
      expect(cpu.user + cpu.system).toBeLessThan(100_000);
    }
  });
});
