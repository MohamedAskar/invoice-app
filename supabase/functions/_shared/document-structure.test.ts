import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { validPdfStructure } from './document-structure.ts';
import { detectDocument, filterAttachment, type GmailMessage, type MimePart } from './gmail-candidate-filter.ts';
import { validPdf } from './gmail-test-fixtures.ts';
import * as runtime from './gmail-sync-runtime.ts';
import { encryptSecret } from './google-oauth.ts';

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

describe('document-structure real-world PDFs', () => {
  it('accepts baseline validPdf', () => {
    expect(validPdfStructure(validPdf('test'))).toBe(true);
  });

  it('accepts incrementally updated PDF with /Prev and second xref/startxref/%%EOF', () => {
    const base = new TextDecoder('latin1').decode(validPdf('v1'));
    const startXrefMatch = base.match(/startxref\n(\d+)\n%%EOF/);
    const prevXref = Number(startXrefMatch![1]);
    const objOffset = base.length;
    const obj = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 99 0 R >>\nendobj\n`;
    const xrefOffset = objOffset + obj.length;
    const padded = String(objOffset).padStart(10, '0');
    const incr = `${obj}xref\n1 1\n${padded} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${prevXref} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    expect(validPdfStructure(enc(base + incr))).toBe(true);
  });

  it('accepts PDF with /XRef stream using FlateDecode + PNG Predictor /DecodeParms', () => {
    const header = '%PDF-1.5\n';
    const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
    const obj3 = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n';
    const body = header + obj1 + obj2 + obj3;
    const xrefOffset = body.length;
    const rawXref = new Uint8Array(5 * 5);
    const compressed = deflateSync(rawXref);
    const xrefHeader = `4 0 obj\n<< /Type /XRef /Size 5 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Columns 4 /Predictor 12 >> /Length ${compressed.length} >>\nstream\n`;
    const xrefFooter = `\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`;
    const bytes = new Uint8Array(body.length + xrefHeader.length + compressed.length + xrefFooter.length);
    bytes.set(enc(body), 0);
    bytes.set(enc(xrefHeader), body.length);
    bytes.set(compressed, body.length + xrefHeader.length);
    bytes.set(enc(xrefFooter), body.length + xrefHeader.length + compressed.length);
    expect(validPdfStructure(bytes)).toBe(true);
  });

  it('accepts PDF with indirect /Length reference and indirect /MediaBox', () => {
    const body = '%PDF-1.4\n';
    const parts = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox 4 0 R /Contents 5 0 R >>\nendobj\n',
      '4 0 obj\n[0 0 595 842]\nendobj\n',
      '5 0 obj\n<< /Length 6 0 R >>\nstream\nBT /F1 12 Tf ET\nendstream\nendobj\n',
      '6 0 obj\n15\nendobj\n',
    ];
    let text = body;
    const offsets: number[] = [];
    for (const p of parts) { offsets.push(text.length); text += p; }
    const xrefOffset = text.length;
    text += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) text += `${String(o).padStart(10, '0')} 00000 n \n`;
    text += `trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    expect(validPdfStructure(enc(text))).toBe(true);
  });

  it('accepts owner-restricted PDF with /Encrypt dictionary', () => {
    const base = new TextDecoder('latin1').decode(validPdf('enc'));
    const encrypted = base.replace('/Root 1 0 R >>', '/Root 1 0 R /Encrypt << /Filter /Standard /V 2 /R 3 >> >>');
    expect(validPdfStructure(enc(encrypted))).toBe(true);
  });

  it('still rejects corrupt sentinel-only PDF', async () => {
    const part: MimePart = { filename: 'Invoice.pdf', mimeType: 'application/pdf', body: { attachmentId: 'a', size: 100 } };
    expect(await detectDocument(enc('%PDF-1.7\nnot a document\n%%EOF'), part)).toBeNull();
  });

  it('still rejects oversized ObjStm decompression bomb', () => {
    const huge = enc('1 0 '.padEnd(10, ' ') + '(' + 'a'.repeat(512 * 1024) + ')');
    const compressed = deflateSync(huge);
    const body = '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n';
    const objStmHeader = `4 0 obj\n<< /Type /ObjStm /N 1 /First 10 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`;
    const rest = `\nendstream\nendobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${body.length + objStmHeader.length + compressed.length + 18}\n%%EOF\n`;
    const bytes = new Uint8Array(body.length + objStmHeader.length + compressed.length + rest.length);
    bytes.set(enc(body), 0);
    bytes.set(enc(objStmHeader), body.length);
    bytes.set(compressed, body.length + objStmHeader.length);
    bytes.set(enc(rest), body.length + objStmHeader.length + compressed.length);
    expect(() => validPdfStructure(bytes)).toThrow();
  });
});

describe('gmail-candidate-filter improvements', () => {
  const msg: GmailMessage = { id: 'm', internalDate: '1788220800000', payload: { headers: [{ name: 'From', value: 'Telekom <info@telekom.de>' }, { name: 'Subject', value: 'Ihre Monatsübersicht' }] } };
  const pdfPart: MimePart = { filename: 'Abrechnung_2026-10.pdf', mimeType: 'application/pdf', body: { attachmentId: 'a', size: 100 } };

  it('includes inline PDFs, x-pdf, and expanded German/English keywords', () => {
    expect(filterAttachment(msg, { ...pdfPart, headers: [{ name: 'Content-Disposition', value: 'inline; filename="Abrechnung_2026-10.pdf"' }] }, 'me@example.test', [], []).include).toBe(true);
    expect(filterAttachment(msg, { ...pdfPart, mimeType: 'application/x-pdf' }, 'me@example.test', [], []).include).toBe(true);
    expect(filterAttachment(msg, { ...pdfPart, filename: 'RE-2026-001.pdf' }, 'me@example.test', [], []).reason).toBe('invoice_filename');
    expect(filterAttachment({ ...msg, payload: { headers: [{ name: 'From', value: 'Stripe <billing@stripe.com>' }, { name: 'Subject', value: 'Your payment statement' }] } }, { ...pdfPart, filename: '2026-10-01.pdf' }, 'me@example.test', [], []).reason).toBe('invoice_subject');
  });

  it('still excludes inline PNGs and Content-ID assets', () => {
    expect(filterAttachment(msg, { filename: 'logo.png', mimeType: 'image/png', headers: [{ name: 'Content-Disposition', value: 'inline' }], body: { attachmentId: 'a', size: 100 } }, 'me@example.test', [], []).include).toBe(false);
    expect(filterAttachment(msg, { ...pdfPart, headers: [{ name: 'Content-ID', value: '<cid>' }] }, 'me@example.test', [], []).include).toBe(false);
  });
});

describe('gmail-sync-runtime retry & non-starvation', () => {
  it('drops 404 messages without recording failed and retries transient failures alongside new mail', async () => {
    const env: Record<string, string> = {
      SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_ANON_KEY: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
      GOOGLE_OAUTH_CLIENT_ID: 'synthetic', GOOGLE_OAUTH_CLIENT_SECRET: 'synthetic',
      GOOGLE_OAUTH_REDIRECT_URI: 'https://app.example/invoice-app/settings/finance',
      GMAIL_APP_ORIGIN: 'https://app.example', GMAIL_TOKEN_ENCRYPTION_KEY: btoa('01234567890123456789012345678901'),
    };
    const encrypted = await encryptSecret('synthetic-access', env.GMAIL_TOKEN_ENCRYPTION_KEY, 'user:access');
    const rpcCalls: { name: string; body: Record<string, unknown> }[] = [];
    const persistence: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : {};
      if (url.pathname.includes('/rest/v1/rpc/')) {
        const name = url.pathname.split('/').at(-1)!; rpcCalls.push({ name, body });
        if (name === 'claim_gmail_sync') return Response.json([{ id: 'connection', user_id: 'user', gmail_address: 'me@example.test', sync_run_id: 'run', sync_cursor: null, access_token_encrypted: encrypted, refresh_token_encrypted: 'synthetic', token_expires_at: new Date(Date.now() + 3600000).toISOString(), history_id: null }]);
        if (name === 'import_gmail_candidate') return Response.json({ candidates: 1, documents: body.p_candidate.documents.length, skipped: 0 });
        if (name === 'gmail_object_is_unreferenced') return Response.json(false);
        return Response.json(null);
      }
      if (url.pathname === '/rest/v1/gmail_imports' && (!options?.method || options.method === 'GET')) {
        if (url.searchParams.has('sha256')) return Response.json([]);
        return Response.json(url.searchParams.get('select') === 'import_state' ? [{ import_state: 'failed' }] : [{ gmail_message_id: 'stuck-404' }, { gmail_message_id: 'retry-ok' }]);
      }
      if (url.pathname === '/rest/v1/expenses' && (!options?.method || options.method === 'GET')) {
        return Response.json(url.searchParams.get('gmail_message_id') === 'eq.already-voided' ? [{ id: 'exp-1' }] : []);
      }
      if (url.pathname.startsWith('/rest/v1/')) return Response.json([]);
      if (url.pathname.startsWith('/storage/v1/object/')) return Response.json({ Key: 'synthetic' });
      throw new Error('Unexpected persistence request');
    };
    const provider: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'me@example.test', historyId: '200' });
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'new-mail' }, { id: 'err-503' }, { id: 'already-voided' }] });
      if (url.pathname.includes('/attachments/')) {
        const bytes = validPdf(url.pathname);
        return Response.json({ data: btoa(String.fromCharCode(...bytes)), size: bytes.length });
      }
      const id = url.pathname.split('/').at(-1)!;
      if (id === 'stuck-404') return new Response('not found', { status: 404 });
      if (id === 'err-503') return new Response('temp error', { status: 503 });
      return Response.json({ id, internalDate: '1788220800000', payload: { headers: [{ name: 'From', value: 'billing@supplier.test' }], parts: [{ filename: 'Invoice.pdf', mimeType: 'application/pdf', body: { attachmentId: 'a', size: 500 } }] } });
    };
    const summary = await runtime.syncRuntime((n) => env[n], provider, persistence).sync('user');
    expect(summary).toEqual({ candidates: 2, documents: 2, ignored: 0, skipped: 2, needsReview: 2 });
    expect(rpcCalls.filter((c) => c.name === 'record_gmail_item_error').map((c) => c.body.p_message_id)).toEqual(['err-503']);
    const importedIds = rpcCalls.filter((c) => c.name === 'import_gmail_candidate').map((c) => (c.body.p_candidate as { messageId: string }).messageId);
    expect(importedIds).toEqual(['retry-ok', 'new-mail']);
    const finish = rpcCalls.find((c) => c.name === 'finish_gmail_sync')!;
    expect(finish.body.p_history_id).toBe('200');
  });
});
