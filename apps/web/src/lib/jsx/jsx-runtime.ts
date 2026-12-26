import * as react from 'react/jsx-runtime';
import { spoken } from '../arabic';

export { Fragment } from 'react/jsx-runtime';
export type { JSX } from 'react/jsx-runtime';
/** React's own runtime, with the words of each element in the reader's language. TypeScript is told to use it in `tsconfig.json`. */
export const jsx: typeof react.jsx = (type, props, key) => react.jsx(type, spoken(type, props as Record<string, unknown>), key);
export const jsxs: typeof react.jsxs = (type, props, key) => react.jsxs(type, spoken(type, props as Record<string, unknown>), key);
