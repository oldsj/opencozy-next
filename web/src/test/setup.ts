import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// A busy machine can take longer than the usual second to show a page. A test may take five in all.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  cleanup();
});
