import * as react from 'react/jsx-dev-runtime';
import { spoken } from '../arabic';

export { Fragment } from 'react/jsx-dev-runtime';
export type { JSX } from 'react/jsx-dev-runtime';
type Dev = (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => unknown;
export const jsxDEV: Dev = (type, props, ...rest) => (react as unknown as { jsxDEV: Dev }).jsxDEV(type, spoken(type, props), ...rest);
