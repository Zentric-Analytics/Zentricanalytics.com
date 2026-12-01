import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertPrivateUploadContent } from '../src/lib/private-upload-validation';
import fixtures from './fixtures/remediation-docx.json';

const bytes = (name: keyof typeof fixtures.fixtures) => Buffer.from(fixtures.fixtures[name].base64, 'base64');
const admit = (data: Buffer) => assertPrivateUploadContent({ name: 'synthetic.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: data.length }, data, 20 * 1024 * 1024);
describe('bounded DOCX structural admission', () => {
  it('retains the independently generated fixture hashes', () => {
    for (const fixture of Object.values(fixtures.fixtures)) expect(crypto.createHash('sha256').update(Buffer.from(fixture.base64, 'base64')).digest('hex')).toBe(fixture.sha256);
  });
  it.each(['stored', 'deflated', 'descriptors', 'utf16'] as const)('accepts an independently .NET ZIP/XML-validated %s DOCX package', name => {
    expect(() => admit(bytes(name))).not.toThrow();
  });
  it.each(['missing-word', 'bad-xml', 'wrong-content-type', 'external-main', 'doctype', 'too-deep', 'unsafe-path', 'wrong-word-namespace', 'not-a-word-package'] as const)('rejects malformed or unsafe package %s', name => {
    expect(() => admit(bytes(name))).toThrow('DOCX container');
  });
  it('rejects the original marker-only payload', () => {
    expect(() => admit(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('[Content_Types].xml')]))).toThrow('DOCX container');
  });
  it.each(['truncated', 'encrypted', 'multi-disk', 'zip64', 'expansion', 'crc', 'duplicate', 'overlap', 'local-size', 'local-name', 'descriptor', 'trailing-content'] as const)('rejects adversarial ZIP metadata: %s', attack => {
    let data = bytes(attack === 'descriptor' ? 'descriptors' : 'stored');
    const end = data.length - 22, central = data.readUInt32LE(end + 16);
    const next = central + 46 + data.readUInt16LE(central + 28) + data.readUInt16LE(central + 30) + data.readUInt16LE(central + 32);
    if (attack === 'truncated') data = data.subarray(0, data.length - 1);
    if (attack === 'encrypted') data.writeUInt16LE(1, central + 8);
    if (attack === 'multi-disk') data.writeUInt16LE(1, end + 4);
    if (attack === 'zip64') data.writeUInt32LE(0xffffffff, central + 24);
    if (attack === 'expansion') data.writeUInt32LE(300 * 1024 * 1024, central + 24);
    if (attack === 'crc') data[data.readUInt16LE(26) + data.readUInt16LE(28) + 30] ^= 1;
    if (attack === 'duplicate') { const name = Buffer.from('[Content_Types].xml'); name.copy(data, next + 46); }
    if (attack === 'overlap') data.writeUInt32LE(0, next + 42);
    if (attack === 'local-size') data.writeUInt32LE(100, 18);
    if (attack === 'local-name') data[30] ^= 1;
    if (attack === 'descriptor') { const compressed = data.readUInt32LE(central + 20), start = 30 + data.readUInt16LE(26) + data.readUInt16LE(28); data[start + compressed + 4] ^= 1; }
    if (attack === 'trailing-content') data = Buffer.concat([data, Buffer.from('unapproved trailing payload')]);
    expect(() => admit(data)).toThrow('DOCX container');
  });
});
