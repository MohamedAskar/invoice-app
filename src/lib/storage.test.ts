import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Invoice } from '@/types/invoice';

const supabaseMock = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('./supabase', () => ({ supabase: supabaseMock }));

import { markInvoiceAsPaid, saveInvoice } from './storage';

const newDraftInvoice: Invoice = {
  id: '11111111-1111-1111-1111-111111111111',
  invoiceNumber: 'INV-001',
  date: '2026-08-31',
  servicePeriodStart: '',
  servicePeriodEnd: '',
  clientId: '22222222-2222-2222-2222-222222222222',
  client: {
    id: '22222222-2222-2222-2222-222222222222',
    name: 'Client', street: '', postalCode: '', city: '', totalInvoiced: 0,
  },
  lineItems: [],
  subtotal: 0, vatRate: 0, vatAmount: 0, total: 0,
  paymentTerms: 14, dueDate: '2026-09-14', status: 'draft', notes: '',
  createdAt: '2026-08-31T00:00:00.000Z', updatedAt: '2026-08-31T00:00:00.000Z',
};

describe('saveInvoice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('upserts a new invoice as a draft without archive metadata', async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    supabaseMock.from.mockImplementation((table: string) => {
      if (table === 'invoices') return { upsert };
      if (table === 'invoice_line_items') return { delete: () => ({ eq: vi.fn().mockResolvedValue({ error: null }) }) };
      throw new Error(`Unexpected table ${table}`);
    });

    await saveInvoice(newDraftInvoice);

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ id: newDraftInvoice.id, status: 'draft' }));
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('pdf_storage_path');
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('pdf_sha256');
  });

  it('updates a legacy pending invoice without invoking INSERT upsert triggers', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: newDraftInvoice.id }, error: null });
    const select = vi.fn().mockReturnValue({ maybeSingle });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    supabaseMock.from.mockImplementation((table: string) => {
      if (table === 'invoices') return { update };
      if (table === 'invoice_line_items') return { delete: () => ({ eq: vi.fn().mockResolvedValue({ error: null }) }) };
      throw new Error(`Unexpected table ${table}`);
    });

    await saveInvoice({ ...newDraftInvoice, status: 'pending', notes: 'Corrected legacy note' });

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending', notes: 'Corrected legacy note' }));
    expect(eq).toHaveBeenCalledWith('id', newDraftInvoice.id);
    expect(update.mock.calls[0][0]).not.toHaveProperty('id');
  });
});

describe('markInvoiceAsPaid', () => {
  beforeEach(() => vi.clearAllMocks());

  it('updates only status and paid_date on invoices without touching line items', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: newDraftInvoice.id }, error: null });
    const select = vi.fn().mockReturnValue({ maybeSingle });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    supabaseMock.from.mockImplementation((table: string) => {
      if (table === 'invoices') return { update };
      throw new Error(`Unexpected table ${table}`);
    });

    await markInvoiceAsPaid(newDraftInvoice.id, '2026-12-23');

    expect(update).toHaveBeenCalledWith({ status: 'paid', paid_date: '2026-12-23' });
    expect(eq).toHaveBeenCalledWith('id', newDraftInvoice.id);
    expect(supabaseMock.from).toHaveBeenCalledTimes(1);
    expect(supabaseMock.from).toHaveBeenCalledWith('invoices');
  });

  it('throws when the database rejects the payment status update', async () => {
    const dbError = new Error('Legacy invoice status is immutable');
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: dbError });
    const select = vi.fn().mockReturnValue({ maybeSingle });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    supabaseMock.from.mockReturnValue({ update });

    await expect(markInvoiceAsPaid(newDraftInvoice.id, '2026-12-23')).rejects.toThrow(
      'Legacy invoice status is immutable'
    );
  });

  it('throws when no matching invoice row was updated', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const select = vi.fn().mockReturnValue({ maybeSingle });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    supabaseMock.from.mockReturnValue({ update });

    await expect(markInvoiceAsPaid(newDraftInvoice.id, '2026-12-23')).rejects.toThrow(
      `Invoice ${newDraftInvoice.id} was not found`
    );
  });
});
