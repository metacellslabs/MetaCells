import * as cheerio from 'cheerio';

export type CheerioAPI = cheerio.CheerioAPI;

export function parseXml(xml: string): CheerioAPI {
  return cheerio.load(xml, { xml: true });
}

export function getTextContent(el: any, $: CheerioAPI): string {
  let text = '';
  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      text += node.data || '';
    } else if (node.type === 'tag') {
      text += getTextContent(node, $);
    }
  });
  return text;
}

export function getDirectText(el: any, $: CheerioAPI): string {
  let text = '';
  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      text += node.data || '';
    }
  });
  return text;
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}
