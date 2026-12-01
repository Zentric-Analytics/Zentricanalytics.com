import { inflateRawSync } from 'node:zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const MAX_ENTRIES = 4096;
const MAX_EXPANDED_BYTES = 256 * 1024 * 1024;
const MAX_XML_BYTES = 16 * 1024 * 1024;
const invalid = () => new Error('The DOCX container is invalid or exceeds safe structural limits.');
const crcTable = Array.from({ length: 256 }, (_, initial) => {
  let value = initial;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
type Part = { name: string; method: number; crc: number; size: number; compressed: Buffer };
type XmlObject = Record<string, unknown>;
function object(value: unknown): XmlObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as XmlObject;
}
function localName(name: string) { return name.slice(name.indexOf(':') + 1); }
function namespace(name: string, node: XmlObject, parent: XmlObject = {}) {
  const key = name.includes(':') ? `@_xmlns:${name.split(':')[0]}` : '@_xmlns';
  return node[key] ?? parent[key];
}
function root(xml: XmlObject) {
  const names = Object.keys(xml).filter(key => !key.startsWith('?') && !key.startsWith('#'));
  if (names.length !== 1) throw invalid();
  return { name: names[0], node: object(xml[names[0]]) };
}
function children(node: XmlObject, name: string) {
  return Object.entries(node).filter(([key]) => !key.startsWith('@') && localName(key) === name)
    .flatMap(([key, values]) => (Array.isArray(values) ? values : [values]).map(value => ({ name: key, node: typeof value === 'string' && !value ? {} : object(value) })));
}
function xml(part: Part) {
  if (part.size > MAX_XML_BYTES || !part.size) throw invalid();
  const bytes = part.method === 0 ? part.compressed : inflateRawSync(part.compressed, { maxOutputLength: MAX_XML_BYTES });
  if (bytes.length !== part.size || crc32(bytes) !== part.crc) throw invalid();
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text) || XMLValidator.validate(text) !== true) throw invalid();
  let tags = 0;
  return new XMLParser({ ignoreAttributes: false, ignoreDeclaration: true, processEntities: false, parseTagValue: false, maxNestedTags: 128,
    updateTag: name => { if (++tags > 200_000) throw invalid(); return name; },
  }).parse(text) as XmlObject;
}

/** Bounded structural admission only. Never extracts to disk or follows links. */
export function assertDocxContainer(buffer: Buffer) {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw invalid();
  let end = -1;
  for (let cursor = buffer.length - 22; cursor >= Math.max(0, buffer.length - 65557); cursor--) {
    if (buffer.readUInt32LE(cursor) === 0x06054b50 && cursor + 22 + buffer.readUInt16LE(cursor + 20) === buffer.length) { end = cursor; break; }
  }
  if (end < 0 || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)) throw invalid();
  const count = buffer.readUInt16LE(end + 10), centralSize = buffer.readUInt32LE(end + 12), centralStart = buffer.readUInt32LE(end + 16);
  if (!count || count > MAX_ENTRIES || count !== buffer.readUInt16LE(end + 8) || centralStart + centralSize !== end) throw invalid();
  const parts = new Map<string, Part>(), ranges: Array<[number, number]> = [];
  let cursor = centralStart, expanded = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = buffer.readUInt16LE(cursor + 8), method = buffer.readUInt16LE(cursor + 10), crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20), size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28), extraLength = buffer.readUInt16LE(cursor + 30), commentLength = buffer.readUInt16LE(cursor + 32), offset = buffer.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || next > end || buffer.readUInt16LE(cursor + 34) || (flags & ~0x080e) || ![0, 8].includes(method) || compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw invalid();
    for (let extra = cursor + 46 + nameLength; extra < cursor + 46 + nameLength + extraLength;) {
      if (extra + 4 > cursor + 46 + nameLength + extraLength) throw invalid();
      const id = buffer.readUInt16LE(extra), length = buffer.readUInt16LE(extra + 2);
      if (id === 1 || extra + 4 + length > cursor + 46 + nameLength + extraLength) throw invalid();
      extra += 4 + length;
    }
    const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = (flags & 0x0800) ? new TextDecoder('utf-8', { fatal: true }).decode(nameBytes) : nameBytes.toString('latin1');
    const segments = name.replace(/\/$/, '').split('/');
    const unsafeCharacter = [...name].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === '\\' || character === ':');
    if (parts.has(name) || name.startsWith('/') || unsafeCharacter || segments.some(part => !part || part === '.' || part === '..')) throw invalid();
    expanded += size;
    if (expanded > MAX_EXPANDED_BYTES || (method === 0 && compressedSize !== size) || offset + 30 > centralStart || buffer.readUInt32LE(offset) !== 0x04034b50) throw invalid();
    const localFlags = buffer.readUInt16LE(offset + 6), localMethod = buffer.readUInt16LE(offset + 8), localNameLength = buffer.readUInt16LE(offset + 26), localExtraLength = buffer.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + localNameLength + localExtraLength;
    let dataEnd = dataStart + compressedSize;
    if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength || dataEnd > centralStart || !buffer.subarray(offset + 30, offset + 30 + nameLength).equals(nameBytes)) throw invalid();
    const localValues = [buffer.readUInt32LE(offset + 14), buffer.readUInt32LE(offset + 18), buffer.readUInt32LE(offset + 22)];
    const expected = [crc, compressedSize, size];
    if (localValues.some((value, i) => value !== expected[i] && (!(flags & 8) || value !== 0))) throw invalid();
    if (flags & 8) {
      if (dataEnd + 12 > centralStart) throw invalid();
      if (buffer.readUInt32LE(dataEnd) === 0x08074b50) dataEnd += 4;
      if (dataEnd + 12 > centralStart || expected.some((value, i) => buffer.readUInt32LE(dataEnd + i * 4) !== value)) throw invalid();
      dataEnd += 12;
    }
    ranges.push([offset, dataEnd]);
    parts.set(name, { name, method, crc, size, compressed: buffer.subarray(dataStart, dataStart + compressedSize) });
    cursor = next;
  }
  if (cursor !== end) throw invalid();
  ranges.sort((a, b) => a[0] - b[0]);
  if (ranges.some((range, i) => i > 0 && range[0] < ranges[i - 1][1])) throw invalid();
  const required = (name: string) => { const part = parts.get(name); if (!part) throw invalid(); return part; };
  const types = root(xml(required('[Content_Types].xml')));
  const typeNamespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
  if (localName(types.name) !== 'Types' || namespace(types.name, types.node) !== typeNamespace || !children(types.node, 'Override').some(part => namespace(part.name, part.node, types.node) === typeNamespace && part.node['@_PartName'] === '/word/document.xml' && part.node['@_ContentType'] === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')) throw invalid();
  const relationships = root(xml(required('_rels/.rels')));
  const relationNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const officeTypes = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument', 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument']);
  const main = children(relationships.node, 'Relationship').filter(part => officeTypes.has(String(part.node['@_Type'])));
  if (localName(relationships.name) !== 'Relationships' || namespace(relationships.name, relationships.node) !== relationNamespace || main.length !== 1 || namespace(main[0].name, main[0].node, relationships.node) !== relationNamespace || !['word/document.xml', '/word/document.xml'].includes(String(main[0].node['@_Target'])) || (main[0].node['@_TargetMode'] && main[0].node['@_TargetMode'] !== 'Internal')) throw invalid();
  const document = root(xml(required('word/document.xml')));
  const wordNamespaces = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
  if (localName(document.name) !== 'document' || !wordNamespaces.has(String(namespace(document.name, document.node))) || !children(document.node, 'body').some(part => wordNamespaces.has(String(namespace(part.name, part.node, document.node))))) throw invalid();
}
