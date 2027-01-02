import { parentPort, workerData } from 'node:worker_threads';

/** Opens one uploaded file, apart from the program, because a broken or hostile file can take all time and memory. */
const { mime, content } = workerData as { mime: string; content: Uint8Array };
const plain = (html: string) => html.replace(/<\/(td|th)>\s*<(td|th)[^>]*>/g, ' | ').replace(/<(br|\/p|\/li|\/tr|\/h\d)[^>]*>/g, '\n').replace(/<\/(table|ul|ol)>/g, '\n\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

async function read(): Promise<string[]> {
  if (mime === 'application/pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(content), { mergePages: false });
    return text;
  }
  const { default: mammoth } = await import('mammoth');
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(content) }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) });
  // A cell holds its text in paragraphs of its own.
  return [plain(value.replace(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/g, (_, t: string, a: string, x: string) => `<${t}${a}>${x.replace(/<\/p>\s*<p[^>]*>/g, ' ').replace(/<\/?p[^>]*>/g, '')}</${t}>`))];
}
read().then((pages) => parentPort!.postMessage({ pages }), (e: unknown) => parentPort!.postMessage({ error: /password/i.test(String((e as Error)?.name) + String((e as Error)?.message)) ? 'locked' : 'broken' }));
