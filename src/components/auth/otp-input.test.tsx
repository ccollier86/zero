import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OTPInput } from './otp-input';

describe('OTPInput accessibility layout', () => {
  test('keeps six slots usable on narrow auth cards and honors reduced motion', () => {
    const markup = renderToStaticMarkup(createElement(OTPInput, {
      value: '',
      onChange: () => {},
    }));

    expect(markup).toContain('max-w-full overflow-x-auto');
    // Let the six wrappers shrink together while preserving the digit height.
    expect(markup.match(/data-zero-auth-digit=/g)).toHaveLength(6);
    expect(markup.match(/w-9 min-w-\[1ch\] sm:w-10/g)).toHaveLength(6);
    expect(markup.match(/h-9 w-full/g)).toHaveLength(6);
    expect(markup.match(/sm:h-10/g)).toHaveLength(6);
    expect(markup).toContain('motion-reduce:transition-none');
  });
});
