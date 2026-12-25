declare module 'bidi-js' {
  export default function bidiFactory(): {
    getEmbeddingLevels(text: string, direction?: 'ltr' | 'rtl'): { levels: Uint8Array };
    getReorderSegments(text: string, levels: { levels: Uint8Array }): [number, number][];
  };
}
